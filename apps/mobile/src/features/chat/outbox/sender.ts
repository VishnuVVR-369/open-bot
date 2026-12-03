import type { MessageView, SendMessageInput, UploadAnswer } from "@open-bot/api";
import {
  beginAttempt,
  sendStarted,
  endAttempt,
  failMessages,
  fileUploaded,
  getOutbox,
  keepOnlyUser,
  messageAlreadySent,
  messageDelivered,
  outboxGeneration,
  outboxSaved,
  retryLater,
  setOutboxSenderActive,
  subscribeOutbox,
  wakeOutbox,
  type OutboxFile,
  type OutboxItem,
} from "../../../lib/outbox";
import { subscribeVersionMismatch, versionMismatch } from "../../../lib/version-check";
import { backoff, sendFailure, uploadFailure, type AttemptFailure } from "./failures";

export interface SenderDeps {
  send(input: SendMessageInput, signal: AbortSignal): Promise<MessageView>;
  upload(file: OutboxFile, signal: AbortSignal): Promise<UploadAnswer>;
  /** Read fresh before every attempt: offline, nothing is tried. */
  online(): Promise<boolean>;
  now(): number;
  /**
   * A message reached the server: lists that show its chat are stale. `refetchChat` when the chat
   * itself must be fetched again: the server had it already, so no answer of it was kept.
   */
  delivered(chatId: string, refetchChat?: boolean): void;
  /** The server says the session is gone. */
  signedOut(): void;
  /** Whether a file kept for a message is still on the phone (the app's storage can be cleared). */
  fileKept(uri: string): boolean;
}

/** What a message says when a file it kept is no longer on the phone. */
export const FILE_GONE = "It's no longer on the phone. Delete this message and attach it again.";

/** How long a send may go unanswered before it counts as lost (and is tried again). */
export const SEND_TIMEOUT_MS = 30_000;

type Outcome = { kind: "sent"; message: MessageView } | AttemptFailure;

/**
 * Drains the outbox while someone is signed in: each chat's messages strictly in the order they
 * were written, one attempt per chat at a time (chats don't wait for each other). Every attempt
 * of a message sends the same client id, so a message whose answer was lost and is sent again is
 * saved once: at least once from here, exactly once on the server.
 *
 * A message the server refused holds the messages after it in its chat, so none arrives before
 * one written earlier; Retry or Delete releases them. Nothing is tried while the phone is offline.
 */
export function createOutboxSender(deps: SenderDeps) {
  /** Chats being drained now. */
  const draining = new Set<string>();
  /**
   * Chats kicked while being drained: the drain may have just found the phone offline or the
   * message backing off, so it goes round once more when it ends, or the wake would be lost.
   */
  const again = new Set<string>();
  let userId: string | null = null;
  /** Aborted when signing out, which ends uploads in flight. */
  let session = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timerAt = Infinity;

  const mine = (item: OutboxItem) => item.userId === userId;
  const head = (chatId: string) =>
    getOutbox().items.find((item) => item.chatId === chatId && mine(item));

  function wakeAt(at: number) {
    if (timer && timerAt <= at) return;
    if (timer) clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(
      () => {
        timer = null;
        timerAt = Infinity;
        kick();
      },
      Math.max(0, at - deps.now()),
    );
  }

  /** Start draining every chat with a message ready to go that isn't being drained already. */
  function kick() {
    if (!userId) return;
    const chats = new Set(
      getOutbox()
        .items.filter(mine)
        .map((item) => item.chatId),
    );
    for (const chatId of chats) {
      if (draining.has(chatId)) again.add(chatId);
      else void drain(chatId);
    }
  }

  async function drain(chatId: string) {
    draining.add(chatId);
    try {
      while (await step(chatId)) {
        // Next message in this chat.
      }
    } catch (error) {
      console.warn("the outbox couldn't send", error);
    } finally {
      draining.delete(chatId);
      if (again.delete(chatId) && userId) void drain(chatId);
    }
  }

  /** One attempt for the chat's first message; true to go on with the chat. */
  async function step(chatId: string): Promise<boolean> {
    const first = head(chatId);
    if (!first || first.failed) return false;
    const wait = first.nextAttemptAt - deps.now();
    if (wait > 0) {
      wakeAt(first.nextAttemptAt);
      return false;
    }
    const generation = outboxGeneration();
    const signal = session.signal;
    if (!(await deps.online())) return false;
    if (signal.aborted || generation !== outboxGeneration()) return false;
    // Edited or deleted meanwhile: start again from whatever is first now.
    const current = head(chatId);
    if (current?.clientId !== first.clientId) return Boolean(current);
    const item = beginAttempt(first.clientId);
    if (!item) return false;
    const outcome = await attempt(item, signal, generation);
    if (generation !== outboxGeneration()) return false;
    if (signal.aborted) {
      endAttempt(item.clientId);
      return false;
    }
    switch (outcome.kind) {
      case "sent":
        messageDelivered(item.clientId, outcome.message);
        deps.delivered(chatId);
        return true;
      case "retry":
        retryLater(item.clientId, deps.now() + backoff(item.attempts + 1), outcome.message);
        return true;
      case "failed": {
        const refused = outcome.wholeChat
          ? getOutbox()
              .items.filter((entry) => entry.chatId === chatId)
              .map((entry) => entry.clientId)
          : [item.clientId];
        failMessages(refused, outcome.message, outcome.wholeChat);
        return false;
      }
      case "alreadySent":
        messageAlreadySent(item.clientId);
        deps.delivered(chatId, true);
        return true;
      case "signedOut":
        endAttempt(item.clientId);
        // Stopped here, at once: other chats' attempts, answered 401 too, must not start the
        // drain again before the sign-out reaches React, and only one sign-out starts.
        if (userId) {
          halt();
          deps.signedOut();
        }
        return false;
    }
  }

  /** Upload what's left of its files, then send it. Never throws. */
  async function attempt(
    item: OutboxItem,
    signal: AbortSignal,
    generation: number,
  ): Promise<Outcome> {
    const attachments = [...item.attachments];
    for (const file of item.files) {
      if (file.attachment) {
        attachments.push(file.attachment);
        continue;
      }
      // Its words can still change (nothing was sent), so it says to attach the file again.
      if (!deps.fileKept(file.uri))
        return { kind: "failed", message: `${file.name}: ${FILE_GONE}`, wholeChat: false };
      const answer = await deps
        .upload(file, signal)
        .catch((): UploadAnswer => ({ kind: "failed", message: "", retryLater: "unreachable" }));
      if (answer.kind !== "complete") return uploadFailure(answer, file.name);
      fileUploaded(item.clientId, file.uploadId, answer.attachment);
      attachments.push(answer.attachment);
    }
    // On disk before it leaves: an app killed once the server has it must not reopen it as a
    // message you can still change (its changed words would come back as a reused id).
    sendStarted(item.clientId);
    await outboxSaved();
    // Signed out while it was saved: it doesn't go (the caller ends the attempt).
    if (signal.aborted || generation !== outboxGeneration()) return { kind: "retry", message: "" };
    const timeout = new AbortController();
    const abort = () => timeout.abort();
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, SEND_TIMEOUT_MS);
    try {
      const message = await deps.send(
        {
          clientId: item.clientId,
          chatId: item.chatId,
          text: item.text,
          attachments,
          mentions: item.mentions,
        },
        timeout.signal,
      );
      return { kind: "sent", message };
    } catch (error) {
      return sendFailure(error);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  }

  const unsubscribe = subscribeOutbox(() => {
    // Only a chat with a message ready now needs a start: one backing off has its timer.
    if (!userId) return;
    const now = deps.now();
    const ready = getOutbox().items.some(
      (item) =>
        mine(item) && !item.failed && item.nextAttemptAt <= now && !draining.has(item.chatId),
    );
    if (ready) kick();
  });

  /** Nothing more is tried, and uploads in flight stop. */
  function halt() {
    userId = null;
    setOutboxSenderActive(false);
    again.clear();
    session.abort();
    if (timer) clearTimeout(timer);
    timer = null;
    timerAt = Infinity;
  }

  return {
    /** Signed in as `user`: send their messages, and forget anyone else's. */
    async start(user: string) {
      if (userId === user) return;
      userId = user;
      session = new AbortController();
      setOutboxSenderActive(true);
      await keepOnlyUser(user);
      kick();
    },
    /** Signed out: nothing more is tried, and uploads in flight stop. */
    stop() {
      halt();
    },
    /** Back online or back in the app: what was backing off goes now. */
    wake() {
      wakeOutbox();
      kick();
    },
    kick,
    dispose() {
      this.stop();
      unsubscribe();
    },
  };
}

export type OutboxSender = ReturnType<typeof createOutboxSender>;

/**
 * Runs the sender for `userId` while the server takes this build (`lib/version-check.ts`), and
 * answers a function that stops it. The moment the server refuses the build, the sender stops,
 * before the refused attempt's own failure is read: that attempt ends as one cut short by a
 * sign-out does, so every message stays as it was, neither tried again nor marked refused, and
 * nothing more is sent to a server that would refuse it. It starts again once the two match.
 */
export function runWhileAccepted(sender: OutboxSender, userId: string): () => void {
  const run = () => (versionMismatch() ? sender.stop() : void sender.start(userId));
  run();
  const unsubscribe = subscribeVersionMismatch(run);
  return () => {
    unsubscribe();
    sender.stop();
  };
}
