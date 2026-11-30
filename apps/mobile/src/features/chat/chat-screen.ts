import type { ChatEntry, RunView } from "@open-bot/api";
import { isRunActive, type ChatStatus } from "@open-bot/domain";
import { lastActive } from "../../lib/time";
import type { PendingMessage } from "./outbox/pending";

/** A row of the chat: a message or a turn from the server, or a message still in the outbox. */
export type TimelineRow = ChatEntry | { type: "pending"; at: string; pending: PendingMessage };

/**
 * The rows with the outbox's messages added, newest first: after everything the server has, in
 * the order you wrote them. One the server has already (its answer may come after the chat's
 * history does) shows only as the server's.
 */
export function withPending(
  rows: ChatEntry[],
  entries: ChatEntry[],
  pending: readonly PendingMessage[],
): TimelineRow[] {
  const saved = new Set(
    entries.flatMap((entry) =>
      entry.type === "message" && entry.message.clientId ? [entry.message.clientId] : [],
    ),
  );
  const unsent: TimelineRow[] = pending
    .filter((entry) => !saved.has(entry.item.clientId))
    .map((entry) => ({ type: "pending", at: entry.item.createdAt, pending: entry }));
  return [...unsent.reverse(), ...rows];
}

/**
 * A row's key. A message is keyed by the id the phone gave it when it has one, so the row of a
 * message being sent stays the same row once the server's copy replaces it: nothing remounts.
 */
export function rowKey(row: TimelineRow): string {
  if (row.type === "pending") return row.pending.item.clientId;
  if (row.type === "message") return row.message.clientId ?? row.message.id;
  return row.run.id;
}

/**
 * The chat's rows, newest first: the list is inverted, so it starts at the bottom and stays there
 * as replies stream. Messages that joined a running turn show inside that turn, not on their own.
 */
export function timelineRows(entries: ChatEntry[], runs: Record<string, RunView>): ChatEntry[] {
  const steered = new Set<string>();
  for (const run of Object.values(runs))
    for (const item of run.timeline.items)
      if (item.kind === "user_message") steered.add(item.messageId);
  return entries
    .filter(
      (entry) =>
        entry.type !== "message" || (!entry.message.steeredRunId && !steered.has(entry.message.id)),
    )
    .reverse();
}

/** A run is superseded once the same teammate and lane has run again after it, so it has no Try again. */
export function supersededRuns(entries: ChatEntry[]): Set<string> {
  const result = new Set<string>();
  const seen = new Set<string>();
  for (const entry of [...entries].reverse()) {
    if (entry.type !== "run") continue;
    const key = `${entry.run.teammateId}:${entry.run.lane ?? "chat"}`;
    if (seen.has(key)) result.add(entry.run.id);
    seen.add(key);
  }
  return result;
}

/** The newest run still going, if any: what a new message adds to, and what Stop stops. */
export function latestActiveRun(runs: Record<string, RunView>): RunView | undefined {
  return Object.values(runs)
    .filter((run) => isRunActive(run.timeline.status))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

/**
 * What the composer says before you type. While a run is waiting on you or paused for the
 * computer, nothing is being done right now, so a message is a note rather than an addition.
 */
export function composerPlaceholder({
  activeName,
  held,
  isGroup,
  name,
}: {
  /** The teammate whose run is going, or null when none is; undefined if their name is unknown. */
  activeName: string | null | undefined;
  held: boolean;
  isGroup: boolean;
  /** The teammate of a direct chat. */
  name: string | undefined;
}): string {
  if (activeName !== null)
    return held
      ? `Add a note for ${activeName ?? "your teammate"}…`
      : `Add to what ${activeName ?? "your teammate"} is doing…`;
  return isGroup ? "Message the group, @ to mention" : `Message ${name ?? "your teammate"}…`;
}

/**
 * The words under the chat's title: what is happening in this chat, or, when nothing is, when a
 * direct chat's teammate was last active (else their job); an idle group says nothing.
 */
export function headerText({
  status,
  isGroup,
  lastActiveAt,
  role,
}: {
  status: Pick<ChatStatus, "activity" | "label">;
  isGroup: boolean;
  lastActiveAt: string | null | undefined;
  role: string | undefined;
}): string | null {
  if (status.activity !== "idle") return status.label;
  if (isGroup) return null;
  return lastActiveAt ? lastActive(lastActiveAt) : (role ?? "");
}
