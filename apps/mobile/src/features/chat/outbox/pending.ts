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
}

/** The outbox's messages with where each stands, in the order written. */
export function pendingMessages(
  items: readonly OutboxItem[],
  sending: ReadonlySet<string>,
  online: boolean,
): PendingMessage[] {
  const refusedChats = new Set<string>();
  return items.map((item) => {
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
    };
  });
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
