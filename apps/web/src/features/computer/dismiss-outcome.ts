import type { TakeoverDismissed } from "@open-bot/api";
import type { Result } from "@/lib/client/mutate";

/** What to tell you after you dismiss a teammate's request: nothing when it was dismissed. */
export type DismissNotice =
  { kind: "error"; message: string } | { kind: "taken"; title: string; description: string } | null;

export function dismissNotice(result: Result<TakeoverDismissed>): DismissNotice {
  if (!result.ok) return { kind: "error", message: result.error };
  // A web server from before `dismissed` says nothing, which means dismissed.
  if (result.data.dismissed !== false) return null;
  return {
    kind: "taken",
    title: "Already taken over",
    description: "You took over for this request, so there was nothing to dismiss.",
  };
}
