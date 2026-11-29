import { LOCKS, withTryLock } from "@open-bot/db";
import type { Context } from "../../context";
import { WorkerError } from "../../core/errors";
import { errorMessage } from "../../logger";

export class ScreenBusy extends WorkerError {
  constructor(message = "The screen is busy. Check it before trying again.") {
    super(409, message);
  }
}

/** How long your own action on a screen waits for the one before it to finish. */
export const OWNER_WAIT_MS = 10_000;

/**
 * A session lock spans botd calls without holding a database transaction open. Work the worker
 * does on its own, and typing a code, give up at once on a screen someone else is using
 * (`waitMs` 0, the default).
 *
 * A waiter holds one of the pool's 10 connections while it waits, and `waitMs` doesn't count the
 * wait for that connection. Only your clicks, and the worker's check after a lease change, wait.
 */
export async function withScreenLock<T>(
  ctx: Pick<Context, "pool" | "log">,
  id: string,
  action: () => Promise<T>,
  { waitMs = 0 }: { waitMs?: number } = {},
): Promise<T> {
  return withTryLock(ctx.pool, LOCKS.screen(id), () => new ScreenBusy(), action, {
    waitMs,
    onUnlockError: (error) =>
      ctx.log.warn("closed a connection that could not let a screen's lock go", {
        error: errorMessage(error),
      }),
  });
}

/**
 * Your own action on a screen: taking it over, handing it back, or dismissing a teammate's request.
 * The page shows a lease change as soon as botd makes it, while the worker is still finishing the
 * action that made it, so the next button is offered before the screen's lock is free. That action
 * waits its turn instead of being refused, and is refused as busy only after `OWNER_WAIT_MS`.
 */
export async function withOwnerScreenLock<T>(
  ctx: Pick<Context, "pool" | "log">,
  id: string,
  action: () => Promise<T>,
): Promise<T> {
  return withScreenLock(ctx, id, action, { waitMs: OWNER_WAIT_MS });
}
