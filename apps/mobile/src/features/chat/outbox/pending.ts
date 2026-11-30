import { mentionedIds } from "@open-bot/chat-core";
import type { OutboxItem } from "../../../lib/outbox";

/**
 * Where an unsent message stands, as its chat shows it:
 * - `queued`: about to go (or waiting for the message before it),
 * - `sending`: an attempt is running,
 * - `offline`: waiting for a connection,
 * - `retrying`: the last attempt got no answer or the server failed; it goes again soon,
 * - `held`: a message before it in its chat was refused, and it waits for that one,
 * - `failed`: refused, with Retry and Delete.
 */
export type PendingStatus = "queued" | "sending" | "offline" | "retrying" | "held" | "failed";

export interface PendingMessage {
  item: OutboxItem;
  status: PendingStatus;
  /** Its words can change: no attempt has started, so the server can't have it. */
  canEdit: boolean;
  /** It can be dropped: never tried, or refused. */
  canDelete: boolean;
  /**
   * It shows where it stands under it. A run of messages in one chat that stand the same way says
   * so once, under the last of them; a refused one always says why, except that messages refused
   * because their chat is gone say it once for all of them.
   */
  showStatus: boolean;
  /** Its chat is gone: how many messages there were refused for that, to delete together. */
  refusedWithChat: number;
}

/** The outbox's messages with where each stands, in the order written. */
export function pendingMessages(
  items: readonly OutboxItem[],
  sending: ReadonlySet<string>,
  online: boolean,
): PendingMessage[] {
  const refusedChats = new Set<string>();
  const goneCounts = new Map<string, number>();
  for (const item of items)
    if (item.failed && item.chatGone)
      goneCounts.set(item.chatId, (goneCounts.get(item.chatId) ?? 0) + 1);
  const result = items.map((item) => {
    const inFlight = sending.has(item.clientId);
    const status: PendingStatus = item.failed
      ? "failed"
      : refusedChats.has(item.chatId)
        ? "held"
        : inFlight
          ? "sending"
          : !online
            ? "offline"
            : item.attempts > 0
              ? "retrying"
              : "queued";
    if (item.failed) refusedChats.add(item.chatId);
    return {
      item,
      status,
      canEdit: !item.attempted && !inFlight,
      canDelete: !inFlight && (!item.attempted || item.failed),
      showStatus: true,
      refusedWithChat: item.failed && item.chatGone ? (goneCounts.get(item.chatId) ?? 0) : 0,
    };
  });
  const next = new Map<string, PendingMessage>();
  for (let index = result.length - 1; index >= 0; index -= 1) {
    const entry = result[index]!;
    const after = next.get(entry.item.chatId);
    const sameRun =
      after?.status === entry.status &&
      (entry.status !== "failed" || (entry.item.chatGone && after.item.chatGone));
    if (sameRun) entry.showStatus = false;
    next.set(entry.item.chatId, entry);
  }
  return result;
}

export interface UnsentSummary {
  count: number;
  /** Something in it was refused and needs you. */
  failed: boolean;
  /** The newest unsent message, for a preview. */
  latest: OutboxItem;
}

/** What's unsent in each chat, for the chat list and Home. */
export function unsentByChat(items: readonly OutboxItem[]): Map<string, UnsentSummary> {
  const result = new Map<string, UnsentSummary>();
  for (const item of items) {
    const known = result.get(item.chatId);
    result.set(item.chatId, {
      count: (known?.count ?? 0) + 1,
      failed: Boolean(known?.failed) || item.failed,
      latest: item,
    });
  }
  return result;
}

/**
 * When a chat was last active, counting what you wrote and haven't sent: a chat you just wrote in
 * moves to the top of the list with the time you wrote, as it will once the message is sent.
 */
export function lastActive(lastActivityAt: string, unsent: UnsentSummary | undefined): string {
  const written = unsent?.latest.createdAt;
  return written && Date.parse(written) > Date.parse(lastActivityAt) ? written : lastActivityAt;
}

/** What signing out asks, saying first that it deletes what hasn't been sent yet. */
export function signOutWarning(unsent: number): string {
  const notifications = "This phone stops getting notifications until you sign in again.";
  if (unsent === 0) return notifications;
  const messages =
    unsent === 1 ? "1 message you wrote hasn't" : `${unsent} messages you wrote haven't`;
  return `${messages} been sent yet. Signing out deletes ${unsent === 1 ? "it" : "them"}. ${notifications}`;
}

/** The line a pending message shows under it, or null to show nothing (yet). */
export function pendingText(status: PendingStatus, error: string | null): string | null {
  switch (status) {
    case "queued":
      return null;
    case "sending":
      return "Sending…";
    case "offline":
      return "Waiting for a connection";
    case "retrying":
      return error ?? "Trying again soon";
    case "held":
      return "Waits for the message above";
    case "failed":
      return error ? `Not sent. ${error}` : "Not sent.";
  }
}

/** A message's words and mentions after you edit it: trimmed, as the composer queues them. */
export function editedMessage(
  item: Pick<OutboxItem, "text" | "mentions">,
  typed: string,
  members: readonly { id: string; name: string }[],
  isGroup: boolean,
): { text: string; mentions: string[] } {
  const text = typed.trim();
  return { text, mentions: editedMentions(item, text, members, isGroup) };
}

/**
 * A message's mentions after its words change: those its old words named are worked out again
 * from the new ones, and those it carried without naming them (asking one teammate of a group
 * about their page) stay.
 */
export function editedMentions(
  item: Pick<OutboxItem, "text" | "mentions">,
  text: string,
  members: readonly { id: string; name: string }[],
  isGroup: boolean,
): string[] {
  if (!isGroup) return item.mentions;
  const named = new Set(mentionedIds(item.text, members));
  const carried = item.mentions.filter((id) => !named.has(id));
  return [...new Set([...carried, ...mentionedIds(text, members)])];
}
