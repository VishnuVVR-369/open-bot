import AsyncStorage from "@react-native-async-storage/async-storage";
import { attachmentSchema, type Attachment, type MessageView } from "@open-bot/api";
import * as Crypto from "expo-crypto";
import { z } from "zod";
import {
  keepOutboxFile,
  pruneOutboxFiles,
  removeAllOutboxFiles,
  removeOutboxFiles,
} from "./outbox-files";

/**
 * The outbox: every message you write on the phone waits here until the server has it, so one
 * written offline survives the app being killed, and messages go in the order you wrote them.
 * This is the store: the chat feature's sender drains it (`features/chat/outbox`). It is shared
 * infrastructure, like the phone connection, because signing out must clear it.
 *
 * One JSON value in AsyncStorage, versioned, rewritten whole after every change, the writes one
 * after another in order. The app has one JavaScript runtime (a notification's background task
 * runs in the same one), so the in-memory state is the one source of truth and changes to it are
 * synchronous: an edit and the sender's start of an attempt can't interleave.
 */

export const OUTBOX_KEY = "openbot:outbox";
const VERSION = 1;
/** The most messages kept unsent, so the store stays small. */
export const MAX_OUTBOX_ITEMS = 50;
/**
 * The most the saved JSON may hold, in UTF-16 units. AsyncStorage reads a value back through
 * Android's 2 MB cursor window, and a unit takes at most 3 bytes as UTF-8.
 */
export const MAX_OUTBOX_CHARS = 600_000;
/** Sent messages remembered per chat, so the chat shows them until its history has them. */
const DELIVERED_PER_CHAT = 30;

const fileSchema = z.object({
  name: z.string(),
  mime: z.string(),
  size: z.number(),
  /** The copy in the app's storage (`outbox-files.ts`). */
  uri: z.string(),
  /** One id for every upload attempt, across restarts. */
  uploadId: z.string(),
  /** Set once uploaded. */
  attachment: attachmentSchema.nullable(),
});
export type OutboxFile = z.infer<typeof fileSchema>;

const itemSchema = z.object({
  /** The send's id, the same for every attempt: the server saves it once. */
  clientId: z.string(),
  /** Who wrote it; only their session sends it. */
  userId: z.string(),
  chatId: z.string(),
  text: z.string(),
  mentions: z.array(z.string()),
  /** Files uploaded before it was written. */
  attachments: z.array(attachmentSchema),
  /** Files picked offline, uploaded before it's sent. */
  files: z.array(fileSchema),
  /** When you wrote it, on the phone's clock. */
  createdAt: z.string(),
  /**
   * The message itself was sent at least once (not only its files): the server may have it, so it
   * can no longer change, and only a refusal (`failed`) lets it be deleted.
   */
  attempted: z.boolean(),
  attempts: z.number().int().nonnegative(),
  /** Not before this time (ms): backing off after a failure that may pass. */
  nextAttemptAt: z.number(),
  /** Why the last attempt failed. */
  error: z.string().nullable(),
  /** Refused: stays until you retry or delete it, and holds later messages in its chat. */
  failed: z.boolean(),
  /**
   * Refused because the chat itself is gone (archived or deleted): retrying can't help, so it
   * offers Delete all instead. Missing from items saved before it existed.
   */
  chatGone: z.boolean().default(false),
});
export type OutboxItem = z.infer<typeof itemSchema>;

export interface OutboxState {
  /** In the order written; a chat's are its slice of this order. */
  items: readonly OutboxItem[];
  /** Client ids with an attempt running now. Not saved: a killed app's attempt simply ends. */
  sending: ReadonlySet<string>;
  /** What the server answered for messages sent from here, by chat (newest last). Not saved. */
  delivered: Readonly<Record<string, readonly (MessageView & { clientId: string })[]>>;
}

/** A refusal to keep a message, in words for you. */
export class OutboxError extends Error {}

const EMPTY: OutboxState = { items: [], sending: new Set(), delivered: {} };
let state: OutboxState = EMPTY;
/** Bumped by `clearOutbox`, so an attempt that started before can't touch what came after. */
let generation = 0;
const listeners = new Set<() => void>();
let writing: Promise<void> = Promise.resolve();

/** The saved items, read from what's stored. Unknown versions and broken items are dropped. */
export function parseOutbox(saved: string | null): OutboxItem[] {
  if (!saved) return [];
  let json: unknown;
  try {
    json = JSON.parse(saved);
  } catch {
    console.warn("the saved outbox isn't JSON; starting empty");
    return [];
  }
  const envelope = z.object({ version: z.number(), items: z.array(z.unknown()) }).safeParse(json);
  if (!envelope.success || envelope.data.version !== VERSION) {
    console.warn("the saved outbox has an unknown shape; starting empty");
    return [];
  }
  return envelope.data.items.flatMap((raw) => {
    const item = itemSchema.safeParse(raw);
    return item.success ? [item.data] : [];
  });
}

const serialize = (items: readonly OutboxItem[]) => JSON.stringify({ version: VERSION, items });

const ready: Promise<void> = AsyncStorage.getItem(OUTBOX_KEY)
  .then((saved) => {
    const items = parseOutbox(saved);
    // A killed app's attempt ended with it.
    state = { ...state, items: [...items, ...state.items] };
    pruneOutboxFiles(new Set(state.items.map((item) => item.clientId)));
    emit();
  })
  .catch((error: unknown) => console.warn("couldn't read the outbox", error));

/** Resolves once the saved outbox is loaded. */
export const outboxLoaded = () => ready;

function emit() {
  for (const listener of listeners) listener();
}

/** Change the state; `save` writes the items after every write before it. */
function update(next: Partial<OutboxState>, save = true) {
  state = { ...state, ...next };
  emit();
  if (!save) return;
  const snapshot = serialize(state.items);
  writing = writing
    .then(() => AsyncStorage.setItem(OUTBOX_KEY, snapshot))
    .catch((error: unknown) => console.warn("couldn't save the outbox", error));
}

const changeItem = (clientId: string, change: (item: OutboxItem) => OutboxItem) =>
  state.items.map((item) => (item.clientId === clientId ? change(item) : item));

export const getOutbox = (): OutboxState => state;
export const outboxGeneration = () => generation;

export function subscribeOutbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let senderActive = false;
/** The sender says whether it's running: the app is open and someone is signed in. */
export function setOutboxSenderActive(active: boolean) {
  senderActive = active;
}
/**
 * Whether something will send what's added now. Not in a notification handler run while the app
 * is closed, nor while signed out: what's added then waits until the app opens.
 */
export const outboxSenderActive = () => senderActive;

/** Resolves once every change so far is saved. */
export const outboxSaved = (): Promise<void> => writing;

function checkRoom(items: readonly OutboxItem[]) {
  if (items.length > MAX_OUTBOX_ITEMS)
    throw new OutboxError(
      `${MAX_OUTBOX_ITEMS} messages are waiting to send already. Send those first.`,
    );
  if (serialize(items).length > MAX_OUTBOX_CHARS)
    throw new OutboxError("That's more than the phone can keep unsent. Send what's waiting first.");
}

export interface NewOutboxMessage {
  userId: string;
  chatId: string;
  text: string;
  mentions: string[];
  attachments: Attachment[];
  /** Files not uploaded yet, copied into the app's storage before the message is kept. */
  files: { uri: string; name: string; mime: string; size: number }[];
}

/**
 * Keep a message to send. Throws `OutboxError` when there's no room, or a file can't be kept;
 * nothing is kept then.
 */
export async function enqueueMessage(message: NewOutboxMessage): Promise<OutboxItem> {
  await ready;
  const started = generation;
  const clientId = Crypto.randomUUID();
  const files: OutboxFile[] = [];
  try {
    for (const [index, file] of message.files.entries())
      files.push({
        name: file.name,
        mime: file.mime,
        size: file.size,
        uri: await keepOutboxFile(clientId, index, file),
        uploadId: Crypto.randomUUID(),
        attachment: null,
      });
  } catch (error) {
    removeOutboxFiles(clientId);
    console.warn("couldn't keep a file for the outbox", error);
    throw new OutboxError("Couldn't keep the attached files on the phone. Attach them again.");
  }
  if (started !== generation) {
    removeOutboxFiles(clientId);
    throw new OutboxError("You signed out.");
  }
  const item: OutboxItem = {
    clientId,
    userId: message.userId,
    chatId: message.chatId,
    text: message.text,
    mentions: message.mentions,
    attachments: message.attachments,
    files,
    createdAt: new Date().toISOString(),
    attempted: false,
    attempts: 0,
    nextAttemptAt: 0,
    error: null,
    failed: false,
    chatGone: false,
  };
  const items = [...state.items, item];
  try {
    checkRoom(items);
  } catch (error) {
    removeOutboxFiles(clientId);
    throw error;
  }
  update({ items });
  return item;
}

/**
 * Change a message's words (and so its mentions) while it isn't being sent and never was. False
 * during an attempt (it goes as it was) or once it was sent (the server may have it as it was).
 */
export function editMessage(clientId: string, change: { text: string; mentions: string[] }) {
  const item = state.items.find((entry) => entry.clientId === clientId);
  if (!item || item.attempted || state.sending.has(clientId)) return false;
  const items = changeItem(clientId, (entry) => ({ ...entry, ...change }));
  checkRoom(items);
  update({ items });
  return true;
}

/**
 * Delete a message that won't be sent: never sent (perhaps a file of it didn't upload), or
 * refused. One being sent, or sent without an answer, may be on the server already, so it stays.
 */
export function deleteMessage(clientId: string): boolean {
  const item = state.items.find((entry) => entry.clientId === clientId);
  if (!item || state.sending.has(clientId) || (item.attempted && !item.failed)) return false;
  update({ items: state.items.filter((entry) => entry.clientId !== clientId) });
  removeOutboxFiles(clientId);
  return true;
}

/** Delete every refused message in a chat that's gone: none of them can be sent. */
export function deleteRefused(chatId: string): number {
  const gone = state.items.filter(
    (entry) => entry.chatId === chatId && entry.failed && !state.sending.has(entry.clientId),
  );
  if (!gone.length) return 0;
  const ids = new Set(gone.map((entry) => entry.clientId));
  update({ items: state.items.filter((entry) => !ids.has(entry.clientId)) });
  for (const id of ids) removeOutboxFiles(id);
  return ids.size;
}

/** Send a refused message again, from the start of its backoff. */
export function retryMessage(clientId: string): boolean {
  const item = state.items.find((entry) => entry.clientId === clientId);
  if (!item?.failed) return false;
  update({
    items: changeItem(clientId, (entry) => ({
      ...entry,
      failed: false,
      chatGone: false,
      error: null,
      attempts: 0,
      nextAttemptAt: 0,
    })),
  });
  return true;
}

/**
 * The sender starts an attempt: its files upload first, and nothing can change it until the
 * attempt ends. Only the send itself (`sendStarted`) can put it on the server.
 */
export function beginAttempt(clientId: string): OutboxItem | null {
  const item = state.items.find((entry) => entry.clientId === clientId);
  if (!item || item.failed || state.sending.has(clientId)) return null;
  update({ sending: new Set([...state.sending, clientId]) }, false);
  return item;
}

/**
 * The message itself is being sent: from now the server may have it, so its words are fixed and
 * only a refusal lets it go. A file that didn't upload stops an attempt before this, so such a
 * message stays yours to edit or delete.
 */
export function sendStarted(clientId: string) {
  update({ items: changeItem(clientId, (item) => ({ ...item, attempted: true })) });
}

/** One of a message's files is uploaded: a later attempt sends it as is. */
export function fileUploaded(clientId: string, uploadId: string, attachment: Attachment) {
  update({
    items: changeItem(clientId, (item) => ({
      ...item,
      files: item.files.map((file) =>
        file.uploadId === uploadId ? { ...file, attachment } : file,
      ),
    })),
  });
}

const withoutSending = (clientIds: readonly string[]) =>
  new Set([...state.sending].filter((id) => !clientIds.includes(id)));

/** The attempt ended in a failure that may pass: try again from `at`. */
export function retryLater(clientId: string, at: number, error: string | null) {
  update({
    items: changeItem(clientId, (item) => ({
      ...item,
      attempts: item.attempts + 1,
      nextAttemptAt: at,
      error,
    })),
    sending: withoutSending([clientId]),
  });
}

/** The attempt ended without saying anything about the message (signed out mid-send). */
export function endAttempt(clientId: string) {
  update({ sending: withoutSending([clientId]) }, false);
}

/** Refused: these stay with Retry and Delete (only Delete when `chatGone`). */
export function failMessages(clientIds: readonly string[], error: string, chatGone = false) {
  update({
    items: state.items.map((item) =>
      clientIds.includes(item.clientId) ? { ...item, failed: true, error, chatGone } : item,
    ),
    sending: withoutSending(clientIds),
  });
}

/** The server has it: it leaves the outbox, and its chat shows the server's copy. */
export function messageDelivered(clientId: string, message: MessageView) {
  const item = state.items.find((entry) => entry.clientId === clientId);
  if (!item) return;
  const shown = (state.delivered[item.chatId] ?? []).filter((entry) => entry.id !== message.id);
  update({
    items: state.items.filter((entry) => entry.clientId !== clientId),
    sending: withoutSending([clientId]),
    delivered: {
      ...state.delivered,
      [item.chatId]: [...shown, { ...message, clientId }].slice(-DELIVERED_PER_CHAT),
    },
  });
  removeOutboxFiles(clientId);
}

/**
 * The server already has a message with this id, so this one isn't sent again: the app was killed
 * after it went out but before it was marked as sent, and it was changed since. The chat shows
 * what the server has.
 */
export function messageAlreadySent(clientId: string) {
  if (!state.items.some((entry) => entry.clientId === clientId)) return;
  update({
    items: state.items.filter((entry) => entry.clientId !== clientId),
    sending: withoutSending([clientId]),
  });
  removeOutboxFiles(clientId);
}

/** Back online, or back in the app: what was backing off may go now. */
export function wakeOutbox() {
  if (!state.items.some((item) => !item.failed && item.nextAttemptAt > 0)) return;
  update({
    items: state.items.map((item) => (item.failed ? item : { ...item, nextAttemptAt: 0 })),
  });
}

/**
 * Forget messages another account wrote: a sign-out clears the outbox, but one cut short (the app
 * killed while signing out) could leave them.
 */
export async function keepOnlyUser(userId: string) {
  await ready;
  const others = state.items.filter((item) => item.userId !== userId);
  if (!others.length) return;
  update({ items: state.items.filter((item) => item.userId === userId) });
  for (const item of others) removeOutboxFiles(item.clientId);
}

/** Signing out: everything unsent is forgotten, here and on disk. */
export async function clearOutbox(): Promise<void> {
  await ready;
  generation += 1;
  state = EMPTY;
  emit();
  const cleared = writing.then(() => AsyncStorage.removeItem(OUTBOX_KEY));
  writing = cleared.catch((error: unknown) => console.warn("couldn't clear the outbox", error));
  removeAllOutboxFiles();
  await writing;
}
