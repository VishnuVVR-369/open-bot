import { createHash } from "node:crypto";
import { screenTakeovers, type TakeoverEndReason } from "@open-bot/db";
import { isOwnerLease, type ComputerHealth } from "@open-bot/domain";

/* What a teammate hears when its screen comes back, and how takeovers ended together are read. */

/** One continuation per interrupted run within the same return, even with several requests. */
export function continuationId(returnId: string, runId: string): string {
  const bytes = createHash("sha256").update(`${returnId}:${runId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 15) | 80;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const AUTO_NOTES: Record<Exclude<TakeoverEndReason, "handed_back">, string> = {
  user_idle: "Control came back automatically after 10 minutes without input from the user.",
  user_disconnected: "Control came back automatically because the user's screen view disconnected.",
};

/**
 * What the teammate hears about how its screen came back. A note you saved with a hand-back botd
 * refused (a computer on another version answers 404) stays yours when control then comes back on
 * its own, so it is delivered with the reason.
 */
export function returnNote(note: string | null, reason: TakeoverEndReason): string | null {
  if (reason === "handed_back") return note;
  if (!note) return AUTO_NOTES[reason];
  return `${AUTO_NOTES[reason]} Before that, they tried to hand it back with this note: ${note}`;
}

export type TakeoverRow = typeof screenTakeovers.$inferSelect;

/** Oldest first, so the same takeovers are read in the same order every time. */
export function byCreation(a: TakeoverRow, b: TakeoverRow): number {
  return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
}

/**
 * The note of takeovers that share a screen and come back together. A hand-back saves its note on
 * every active takeover of the screen, so the note belongs to all of them: one without a note is a
 * request that joined after it was saved, and must not hide it. Each save writes every active row,
 * so the newest row with a note holds the newest save; that one wins if notes ever differ, since
 * the owner replaced the older one.
 */
export function groupNote(rows: TakeoverRow[]): string | null {
  return rows.toSorted(byCreation).findLast((row) => row.note)?.note ?? null;
}

/** Whether you hold the screen, as botd says in `health`. */
export function ownerHolds(health: ComputerHealth, screenId: string): boolean {
  return isOwnerLease(health.screens.find((s) => s.id === screenId)?.lease ?? null);
}

/** Why takeovers ended together came back: one update ends them all with the same reason. */
export function groupReason(rows: TakeoverRow[]): TakeoverEndReason {
  return (
    rows.find((row) => row.endReason && row.endReason !== "handed_back")?.endReason ?? "handed_back"
  );
}
