import type { EgressMode } from "@open-bot/domain";

/**
 * Changing where the computer's browser goes online, from Settings. Platform-free, so it's
 * tested in Node.
 */

export type EgressModeChange =
  { outcome: "unchanged" } | { outcome: "saved" } | { outcome: "failed"; error: unknown };

/**
 * Saves the new mode unless it's the one already set. The status is read again either way once
 * something was sent, so the row shows what the server has, even after a failure.
 */
export async function changeEgressMode({
  current,
  next,
  save,
  refresh,
}: {
  current: EgressMode | undefined;
  next: EgressMode;
  save: (mode: EgressMode) => Promise<unknown>;
  refresh: () => Promise<unknown>;
}): Promise<EgressModeChange> {
  if (next === current) return { outcome: "unchanged" };
  try {
    await save(next);
    return { outcome: "saved" };
  } catch (error) {
    return { outcome: "failed", error };
  } finally {
    await refresh().catch(() => {});
  }
}
