import { createHash, randomUUID } from "node:crypto";
import {
  teammates,
  screenTakeovers,
  runs,
  screenOperations,
  takeoverDeliveries,
  type TakeoverEndReason,
} from "@open-bot/db";
import {
  isOwnerLease,
  isRunActive,
  leaseVersionKnown,
  type ComputerHealth,
  type LeaseHolder,
  type LeaseVersion,
  type TakeoverRequestItem,
} from "@open-bot/domain";
import { and, desc, eq, inArray, isNull, min, sql } from "drizzle-orm";
import { publishApp, type Context } from "../../context";
import { createNotification } from "../notifications";
import { enqueueRun } from "../../runs/queue";
import { appendRunEvent } from "../../runs/events";
import { errorMessage } from "../../logger";
import type { RunSession } from "../../runs/session";
import type { SessionRegistry } from "../../runs/registry";
import { OWNER_WAIT_MS, ScreenBusy, withOwnerScreenLock, withScreenLock } from "./screen-lock";
import {
  CODE_HANDED_BACK_NOTE,
  handBackEndedOperations,
  operationNeedsOwner,
} from "./screen-operations";

const REQUEST_WAIT_MS = 10 * 60_000;

/** One continuation per interrupted run within the same return, even with several requests. */
function continuationId(returnId: string, runId: string): string {
  const bytes = createHash("sha256").update(`${returnId}:${runId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 15) | 80;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type TakeoverWaitResult =
  { status: "handed_back"; note: string | null } | { status: "dismissed" } | { status: "pending" };

const AUTO_NOTES: Record<Exclude<TakeoverEndReason, "handed_back">, string> = {
  user_idle: "Control came back automatically after 10 minutes without input from the user.",
  user_disconnected: "Control came back automatically because the user's screen view disconnected.",
};

/**
 * What the teammate hears about how its screen came back. A note you saved with a hand-back botd
 * refused (a computer on another version answers 404) stays yours when control then comes back on
 * its own, so it is delivered with the reason.
 */
function returnNote(note: string | null, reason: TakeoverEndReason): string | null {
  if (reason === "handed_back") return note;
  if (!note) return AUTO_NOTES[reason];
  return `${AUTO_NOTES[reason]} Before that, they tried to hand it back with this note: ${note}`;
}

type TakeoverRow = typeof screenTakeovers.$inferSelect;

/** Oldest first, so the same takeovers are read in the same order every time. */
function byCreation(a: TakeoverRow, b: TakeoverRow): number {
  return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
}

/**
 * The note of takeovers that share a screen and come back together. A hand-back saves its note on
 * every active takeover of the screen, so the note belongs to all of them: one without a note is a
 * request that joined after it was saved, and must not hide it. Each save writes every active row,
 * so the newest row with a note holds the newest save; that one wins if notes ever differ, since
 * the owner replaced the older one.
 */
function groupNote(rows: TakeoverRow[]): string | null {
  return rows.toSorted(byCreation).findLast((row) => row.note)?.note ?? null;
}

/** Whether you hold the screen, as botd says in `health`. */
function ownerHolds(health: ComputerHealth, screenId: string): boolean {
  return isOwnerLease(health.screens.find((s) => s.id === screenId)?.lease ?? null);
}

/**
 * botd said you let a screen go, and nothing has settled its takeovers since: the reason botd gave
 * (only after you were idle or disconnected), and its version of the change, from a botd that
 * numbers them.
 */
interface Release {
  reason?: TakeoverEndReason;
  version?: LeaseVersion;
}

export interface TakeoverOptions {
  /** How long the check after botd says you let a screen go waits for an action in flight there. */
  releaseCheckWaitMs?: number;
}

/** Why takeovers ended together came back: one update ends them all with the same reason. */
function groupReason(rows: TakeoverRow[]): TakeoverEndReason {
  return (
    rows.find((row) => row.endReason && row.endReason !== "handed_back")?.endReason ?? "handed_back"
  );
}

/**
 * You taking control of a teammate's screen, handing it back, and teammates asking you to take over.
 * Every teammate has its own screen, so a takeover stops only that teammate; the others keep working.
 * botd owns the leases; this service records takeovers and tells the teammates what happened.
 */
export class TakeoverService {
  /** Runs waiting for you to hand back, by takeover id. */
  private readonly waiters = new Map<
    string,
    { runId: string; resolve: (result: TakeoverWaitResult) => void }
  >();
  /** Screens you are handing back right now, so the lease change isn't treated as a timeout. */
  private readonly handingBack = new Set<string>();
  /** Releases botd reported that nothing has settled yet, by screen. */
  private readonly released = new Map<string, Release>();
  /** Checks of a release still running, so shutdown waits for them. */
  private readonly checks = new Set<Promise<void>>();
  private stopping = false;
  private readonly releaseCheckWaitMs: number;

  constructor(
    private readonly ctx: Context,
    private readonly sessions: SessionRegistry,
    { releaseCheckWaitMs = OWNER_WAIT_MS }: TakeoverOptions = {},
  ) {
    this.releaseCheckWaitMs = releaseCheckWaitMs;
    ctx.computer.on("lease", (screenId, holder, previous, reason, version) => {
      // Control can come back without you pressing "Hand back": after inactivity or a lost connection.
      if (isOwnerLease(previous) && !isOwnerLease(holder) && !this.handingBack.has(screenId)) {
        // A note a hand-back saved before botd refused it (a computer on another version) stays:
        // the lease then ends here, when the computer restarts or you go idle or disconnect, and
        // `returnNote` delivers the note with the reason.
        const release: Release = {
          ...((reason === "user_idle" || reason === "user_disconnected") && { reason }),
          ...(version && { version }),
        };
        this.released.set(screenId, release);
        this.check(screenId, release);
      }
      void publishApp(ctx, { type: "lease" });
    });
  }

  /**
   * Starts the check of a release, unless the worker is shutting down: the release is then the next
   * start's to settle, whose 30-second check ends takeovers on a screen botd no longer holds for you.
   */
  private check(screenId: string, release: Release): void {
    if (this.stopping) return;
    const checking: Promise<void> = this.finishIfReleased(screenId, release)
      .catch((error: unknown) =>
        this.ctx.log.error("could not finish a takeover", { error: errorMessage(error) }),
      )
      .finally(() => this.checks.delete(checking));
    this.checks.add(checking);
  }

  /** At shutdown: starts no more checks of a release, and waits for those running. */
  async stop(): Promise<void> {
    this.stopping = true;
    while (this.checks.size) await Promise.allSettled([...this.checks]);
  }

  /**
   * botd says you no longer hold the screen. Its event can be late: botd sends events and answers on
   * different connections, so a hand-back's release event can arrive after the take-over queued
   * behind it already holds the screen again. A botd that numbers its changes lets the worker's copy
   * drop that event (`ComputerClient`), so it never gets here; for one that doesn't, the takeovers
   * end only if botd, asked again under the screen's lock (after any take-over in flight finished),
   * says you still don't hold it. A take-over or hand-back that ran first may already have settled
   * the release (`finishReleasedBefore`, `handBack`).
   *
   * - botd can't be asked (it is unreachable, or the computer disconnected meanwhile): they end on
   *   botd's word, with its reason. A late event is only possible while botd answers.
   * - The screen is still busy after the wait (a code typing there): the release stays noted, and
   *   the 30-second check ends them with its reason.
   */
  private async finishIfReleased(screenId: string, release: Release): Promise<void> {
    try {
      await withScreenLock(
        this.ctx,
        screenId,
        async () => {
          if (this.released.get(screenId) !== release) return;
          let held: boolean;
          try {
            held = ownerHolds(await this.ctx.computer.fetchHealth({ fresh: true }), screenId);
          } catch (error) {
            this.ctx.log.warn("could not ask the computer who holds a screen it says you let go", {
              screenId,
              error: errorMessage(error),
            });
            held = false;
          }
          if (!held) {
            await this.finishActive(screenId, release);
            return;
          }
          // You hold it again: the event was older than a take-over since.
          this.released.delete(screenId);
        },
        { waitMs: this.releaseCheckWaitMs },
      );
    } catch (error) {
      if (!(error instanceof ScreenBusy)) throw error;
      this.ctx.log.info("left a released screen to the 30-second check: it is busy", { screenId });
    }
  }

  /**
   * botd said you let the screen go (after you were idle or disconnected) just before this take-over,
   * whose turn the check of that release is still waiting for. Those takeovers end first, with their
   * reason, so the teammate hears control came back, and this take-over starts a new one instead of
   * joining them. Not when you still held the screen as botd took it for you: the release was older
   * than a take-over since. Nor when botd made the release after this take-over: that is the check's.
   */
  private async finishReleasedBefore(
    screenId: string,
    previous: LeaseHolder,
    version: LeaseVersion | undefined,
  ): Promise<void> {
    const release = this.released.get(screenId);
    if (!release || isOwnerLease(previous)) return;
    if (release.version && version && !leaseVersionKnown(release.version, version)) return;
    await this.finishActive(screenId, release);
  }

  private requestItem(
    row: typeof screenTakeovers.$inferSelect,
    resolution: TakeoverRequestItem["resolution"],
    note?: string | null,
  ): TakeoverRequestItem {
    return {
      id: row.itemId!,
      kind: "takeover_request",
      takeoverRequestId: row.id,
      reason: row.reason ?? "",
      resolution,
      ...(note ? { note } : {}),
      status: resolution === "pending" || resolution === "taken" ? "running" : "completed",
      startedAt: row.createdAt.toISOString(),
      ...(resolution === "handed_back" || resolution === "dismissed"
        ? { completedAt: new Date().toISOString() }
        : {}),
    };
  }

  private async writeRequestItem(
    row: typeof screenTakeovers.$inferSelect,
    item: TakeoverRequestItem,
  ) {
    if (!row.requestedByRunId || !row.itemId) return;
    const session = this.sessions.get(row.requestedByRunId);
    if (session) {
      session.putItem(item);
      return;
    }
    const [run] = await this.ctx.db
      .select({ chatId: runs.chatId })
      .from(runs)
      .where(eq(runs.id, row.requestedByRunId));
    if (run)
      await appendRunEvent(this.ctx, row.requestedByRunId, run.chatId, { type: "item", item });
  }

  /** A teammate asks you to take over its screen. Waits up to 10 minutes for you to hand back. */
  async requestFromTeammate(
    session: RunSession,
    input: { reason: string; itemId: string },
  ): Promise<TakeoverWaitResult> {
    const screenId = session.teammate.id;
    const [row] = await this.ctx.db
      .insert(screenTakeovers)
      .values({
        screenId,
        status: "requested",
        requestedByRunId: session.run.id,
        requestedByTeammateId: session.teammate.id,
        reason: input.reason,
        itemId: input.itemId,
      })
      .returning();
    // If you already have control of this screen, the request joins your current takeover.
    if (isOwnerLease(this.ctx.computer.lease(screenId))) {
      await this.ctx.db
        .update(screenTakeovers)
        .set({ status: "active", startedAt: new Date() })
        .where(and(eq(screenTakeovers.id, row!.id), eq(screenTakeovers.status, "requested")));
      session.putItem(this.requestItem(row!, "taken"));
    } else {
      session.putItem(this.requestItem(row!, "pending"));
    }
    await createNotification(this.ctx, {
      kind: "takeover_request",
      title: `${session.teammate.name} needs you to take over`,
      body: input.reason,
      teammateId: session.teammate.id,
      chatId: session.chat.id,
      runId: session.run.id,
      takeoverId: row!.id,
    });
    await publishApp(this.ctx, { type: "takeovers" });

    return session.whileWaiting(
      "takeover",
      () =>
        new Promise<TakeoverWaitResult>((resolve) => {
          const timer = setTimeout(() => {
            this.waiters.delete(row!.id);
            resolve({ status: "pending" });
          }, REQUEST_WAIT_MS);
          this.waiters.set(row!.id, {
            runId: session.run.id,
            resolve: (result) => {
              clearTimeout(timer);
              this.waiters.delete(row!.id);
              resolve(result);
            },
          });
        }),
    );
  }

  /** The run ended: stop waiting for it, so handing back later starts a new run instead. */
  releaseRun(runId: string): void {
    for (const waiter of [...this.waiters.values()])
      if (waiter.runId === runId) waiter.resolve({ status: "pending" });
  }

  /** You take control of a teammate's screen. That teammate stops using it until you hand it back. */
  async take(screenId: string): Promise<void> {
    const { previous, version } = await this.ctx.computer.takeByUser(screenId);
    await this.finishReleasedBefore(screenId, previous, version);
    await this.recordTake(screenId, previous);
  }

  /** Records that you hold the screen: its requests become active and an interrupted run is noted. */
  async recordTake(screenId: string, previous: LeaseHolder): Promise<void> {
    const now = new Date();
    const onScreen = eq(screenTakeovers.screenId, screenId);
    const pending = await this.ctx.db
      .update(screenTakeovers)
      .set({ status: "active", startedAt: now })
      .where(and(eq(screenTakeovers.status, "requested"), onScreen))
      .returning();
    const [active] = await this.ctx.db
      .select()
      .from(screenTakeovers)
      .where(and(eq(screenTakeovers.status, "active"), onScreen))
      .orderBy(desc(screenTakeovers.createdAt))
      .limit(1);
    const interruptedRunId = previous?.kind === "run" ? previous.runId : null;
    if (!active) {
      await this.ctx.db
        .insert(screenTakeovers)
        .values({ screenId, status: "active", startedAt: now, interruptedRunId });
    } else if (interruptedRunId) {
      // Only an active takeover without one: the row decides, not what was read above.
      await this.ctx.db
        .update(screenTakeovers)
        .set({ interruptedRunId })
        .where(
          and(
            eq(screenTakeovers.id, active.id),
            eq(screenTakeovers.status, "active"),
            isNull(screenTakeovers.interruptedRunId),
          ),
        );
    }
    for (const row of pending) await this.writeRequestItem(row, this.requestItem(row, "taken"));
    await publishApp(this.ctx, { type: "takeovers" });
    await publishApp(this.ctx, { type: "lease" });
  }

  /**
   * You hand a screen back, optionally with a note for its teammate. The caller holds the screen's
   * lock. A screen botd holds for you that the reconciler hasn't adopted yet (a code entry the worker
   * restarted during) is adopted first, so your note and the teammate's return aren't lost.
   */
  async handBack(screenId: string, note: string | null, clearCode = false): Promise<void> {
    this.handingBack.add(screenId);
    try {
      await this.adoptIfHeld(screenId);
      await this.ctx.db
        .update(screenTakeovers)
        .set({ note: note?.trim() || null, endReason: "handed_back" })
        .where(and(eq(screenTakeovers.status, "active"), eq(screenTakeovers.screenId, screenId)));
      const { released } = await this.ctx.computer.releaseByUser(
        screenId,
        "handed_back",
        clearCode,
      );
      if (!released && ownerHolds(await this.ctx.computer.fetchHealth({ fresh: true }), screenId))
        throw new ScreenBusy("The code may still be visible. Clear the code before handing back.");
      // botd had already let the screen go when you pressed it, after you were idle or disconnected:
      // the teammate hears that, with your note.
      const reason = (!released && this.released.get(screenId)?.reason) || "handed_back";
      await this.finishActive(screenId, { note: note?.trim() || null, reason });
      // The screen passed the safety check on the way back: settle its code entries now, not on the
      // reconciler's next pass, so the phone stops showing "Outcome unknown".
      await handBackEndedOperations(this.ctx.db);
    } finally {
      this.handingBack.delete(screenId);
    }
  }

  /**
   * Dismiss a teammate's request without taking over. Never while a code is typing on that screen:
   * it waits its turn there, like your other actions.
   * Returns false when you took over for the request first (from another tab, or just before this
   * waited its turn): it is active, or has ended since, so there was nothing left to dismiss.
   * A request already dismissed, or one that doesn't exist, counts as dismissed.
   */
  async dismiss(takeoverId: string): Promise<boolean> {
    const [request] = await this.ctx.db
      .select({ screenId: screenTakeovers.screenId })
      .from(screenTakeovers)
      .where(eq(screenTakeovers.id, takeoverId));
    if (!request) return true;
    if (request.screenId)
      return withOwnerScreenLock(this.ctx, request.screenId, () => this.dismissNow(takeoverId));
    return this.dismissNow(takeoverId);
  }

  private async dismissNow(takeoverId: string): Promise<boolean> {
    const [row] = await this.ctx.db
      .update(screenTakeovers)
      .set({ status: "dismissed", endedAt: new Date() })
      .where(and(eq(screenTakeovers.id, takeoverId), eq(screenTakeovers.status, "requested")))
      .returning();
    if (!row) {
      const [now] = await this.ctx.db
        .select({ status: screenTakeovers.status })
        .from(screenTakeovers)
        .where(eq(screenTakeovers.id, takeoverId));
      return now?.status !== "active" && now?.status !== "ended";
    }
    this.ctx.events.emit("takeoverEnded", row.id);
    await this.writeRequestItem(row, this.requestItem(row, "dismissed"));
    this.waiters.get(row.id)?.resolve({ status: "dismissed" });
    await publishApp(this.ctx, { type: "takeovers" });
    return true;
  }

  /**
   * Ends the screen's active takeovers. `ending` holds only what the caller learned just now: your
   * note from the hand-back you just made, or the reason botd gave. Everything else is the row's
   * own, read by this same update under its row lock, so a note saved after the caller looked
   * (a hand-back botd refused) is never overwritten with an older value.
   */
  private async finishActive(
    screenId: string,
    ending: { note?: string | null; reason?: TakeoverEndReason } = {},
  ): Promise<void> {
    await this.ctx.db.transaction(async (tx) => {
      // Every takeover ended together shares one return, so each teammate hears about it once.
      const continuationRunId = randomUUID();
      const ended = await tx
        .update(screenTakeovers)
        .set({
          status: "ended",
          endedAt: new Date(),
          ...(ending.note !== undefined && { note: ending.note }),
          endReason: ending.reason ?? sql`coalesce(${screenTakeovers.endReason}, 'handed_back')`,
        })
        .where(and(eq(screenTakeovers.status, "active"), eq(screenTakeovers.screenId, screenId)))
        .returning();
      for (const row of ended)
        await tx
          .insert(takeoverDeliveries)
          .values({ id: row.id, continuationRunId })
          .onConflictDoNothing();
    });
    // Every takeover the screen had ended, so a release noted before is settled.
    this.released.delete(screenId);
    await this.deliverReturns();
  }

  /**
   * Finishes what a worker restart or a partly failed hand-back left behind: an active takeover
   * whose screen you no longer hold, a code verified safe but not yet handed back, and screens
   * paused because a code may still be visible. Runs on startup and every 30 seconds.
   */
  async reconcile(): Promise<void> {
    if (this.ctx.computer.online) {
      // Only which screens to look at: each takeover is read again under its screen's lock, since
      // a hand-back may save its note in between.
      const screens = await this.ctx.db
        .selectDistinct({ screenId: screenTakeovers.screenId })
        .from(screenTakeovers)
        .where(eq(screenTakeovers.status, "active"))
        .orderBy(screenTakeovers.screenId);
      for (const { screenId } of screens) {
        if (!screenId) continue;
        try {
          await withScreenLock(this.ctx, screenId, async () => {
            // Noted before botd is asked, so botd's answer includes it.
            const release = this.released.get(screenId);
            if (!ownerHolds(await this.ctx.computer.fetchHealth({ fresh: true }), screenId)) {
              // With the reason botd gave, when the check of its release couldn't run.
              await this.finishActive(screenId, release ?? {});
              return;
            }
            // You hold it: a release noted before was older than a take-over since.
            if (release && this.released.get(screenId) === release) this.released.delete(screenId);
            const rows = await this.ctx.db
              .select()
              .from(screenTakeovers)
              .where(
                and(eq(screenTakeovers.status, "active"), eq(screenTakeovers.screenId, screenId)),
              )
              .orderBy(screenTakeovers.createdAt, screenTakeovers.id);
            if (!rows.length) return;
            const [operation] = await this.ctx.db
              .select()
              .from(screenOperations)
              .where(
                and(
                  inArray(
                    screenOperations.takeoverId,
                    rows.map((row) => row.id),
                  ),
                  eq(screenOperations.status, "safe"),
                ),
              )
              .orderBy(screenOperations.createdAt, screenOperations.id)
              .limit(1);
            if (!operation) return;
            try {
              // A note you saved on any of them stays yours, even on the request the code was for.
              await this.handBack(screenId, groupNote(rows) ?? CODE_HANDED_BACK_NOTE);
            } catch (error) {
              if (!(error instanceof ScreenBusy)) throw error;
              await operationNeedsOwner(this.ctx.db, operation.id, error.message);
            }
          });
        } catch (error) {
          if (!(error instanceof ScreenBusy)) throw error;
        }
      }
      const health = await this.ctx.computer.fetchHealth();
      await this.adoptHeldScreens(health);
      await this.notifyPausedScreens(health);
    }
    // Once a takeover ended, its screen passed the safety check on the way back.
    await handBackEndedOperations(this.ctx.db);
    await this.deliverReturns();
  }

  /**
   * Records a takeover for each teammate's screen botd holds for you without an active one here, so
   * handing it back reaches the teammate and answers its requests. A code entry whose answer was
   * lost, or that was typing when the worker restarted, can leave botd holding a screen this
   * worker never recorded.
   */
  private async adoptHeldScreens(health: ComputerHealth): Promise<void> {
    const held = health.screens.filter((s) => isOwnerLease(s.lease)).map((s) => s.id);
    if (!held.length) return;
    const known = await this.ctx.db
      .select({ id: teammates.id })
      .from(teammates)
      .where(inArray(teammates.id, held));
    for (const { id: screenId } of known) {
      try {
        // Read both again under the lock: a take or hand-back may have finished in between.
        await withScreenLock(this.ctx, screenId, () => this.adoptIfHeld(screenId));
      } catch (error) {
        if (!(error instanceof ScreenBusy)) throw error;
      }
    }
  }

  /** Records a takeover if botd holds the screen for you and none is active here. Caller holds the screen's lock. */
  private async adoptIfHeld(screenId: string): Promise<void> {
    const [active] = await this.ctx.db
      .select({ id: screenTakeovers.id })
      .from(screenTakeovers)
      .where(and(eq(screenTakeovers.status, "active"), eq(screenTakeovers.screenId, screenId)))
      .limit(1);
    if (active) return;
    if (!ownerHolds(await this.ctx.computer.fetchHealth(), screenId)) return;
    await this.recordTake(screenId, null);
  }

  /** Screens paused because your code may still be visible. You hear about each pause once. */
  private readonly pausedScreens = new Set<string>();

  private async notifyPausedScreens(health: ComputerHealth): Promise<void> {
    const paused = new Set(
      health.screens
        .filter((s) => isOwnerLease(s.lease) && s.lease.pausedForSafety)
        .map((s) => s.id),
    );
    for (const id of this.pausedScreens) if (!paused.has(id)) this.pausedScreens.delete(id);
    for (const id of paused) {
      if (this.pausedScreens.has(id)) continue;
      const [teammate] = await this.ctx.db
        .select({ name: teammates.name })
        .from(teammates)
        .where(eq(teammates.id, id));
      // A screen whose teammate was removed has nobody to open it for.
      if (!teammate) continue;
      await createNotification(this.ctx, {
        kind: "takeover_request",
        title: `${teammate.name}'s screen is paused`,
        body: "Your code may still be visible. Open the computer to check.",
        teammateId: id,
        chatId: null,
        runId: null,
      });
      this.pausedScreens.add(id);
    }
  }

  private delivering = false;
  private deliverAgain = false;

  /** Tells teammates about every ended takeover not yet delivered. Safe to call from anywhere. */
  private async deliverReturns(): Promise<void> {
    if (this.delivering) {
      this.deliverAgain = true;
      return;
    }
    this.delivering = true;
    try {
      do {
        this.deliverAgain = false;
        await this.deliverPendingReturns();
      } while (this.deliverAgain);
    } finally {
      this.delivering = false;
    }
  }

  private async deliverPendingReturns(): Promise<void> {
    // Oldest return first.
    const pending = await this.ctx.db
      .select({ continuationRunId: takeoverDeliveries.continuationRunId })
      .from(takeoverDeliveries)
      .where(isNull(takeoverDeliveries.deliveredAt))
      .groupBy(takeoverDeliveries.continuationRunId)
      .orderBy(min(takeoverDeliveries.createdAt), takeoverDeliveries.continuationRunId);
    for (const { continuationRunId } of pending) {
      try {
        // Another worker process may be delivering the same return.
        await withScreenLock(this.ctx, `return:${continuationRunId}`, async () => {
          const ended = (
            await this.ctx.db
              .select({ takeover: screenTakeovers })
              .from(takeoverDeliveries)
              .innerJoin(screenTakeovers, eq(screenTakeovers.id, takeoverDeliveries.id))
              .where(
                and(
                  eq(takeoverDeliveries.continuationRunId, continuationRunId),
                  isNull(takeoverDeliveries.deliveredAt),
                ),
              )
              .orderBy(screenTakeovers.createdAt, screenTakeovers.id)
          ).map((row) => row.takeover);
          if (!ended.length) return;
          await this.deliverReturn(ended, continuationRunId);
          for (const row of ended) this.ctx.events.emit("takeoverEnded", row.id);
          await this.ctx.db
            .update(takeoverDeliveries)
            .set({ deliveredAt: new Date() })
            .where(eq(takeoverDeliveries.continuationRunId, continuationRunId));
        });
      } catch (error) {
        if (!(error instanceof ScreenBusy)) throw error;
      }
    }
  }

  private async deliverReturn(ended: TakeoverRow[], continuationRunId: string): Promise<void> {
    // Every takeover in the return gets the group's note, whichever of them saved it.
    const effectiveNote = returnNote(groupNote(ended), groupReason(ended));
    const delivered = new Set<string>();

    // 1. Teammates that asked you to take over get your note as the answer to their request.
    for (const row of ended.filter((r) => r.requestedByRunId)) {
      await this.writeRequestItem(row, this.requestItem(row, "handed_back", effectiveNote));
      const waiter = this.waiters.get(row.id);
      if (waiter) {
        waiter.resolve({ status: "handed_back", note: effectiveNote });
        delivered.add(row.requestedByRunId!);
      } else if (row.requestedByTeammateId) {
        const [run] = await this.ctx.db
          .select()
          .from(runs)
          .where(eq(runs.id, row.requestedByRunId!));
        if (run && !this.sessions.find(run.chatId, run.teammateId, run.lane)) {
          await enqueueRun(this.ctx, {
            id: continuationId(continuationRunId, run.id),
            chatId: run.chatId,
            teammateId: run.teammateId,
            trigger: "hand_back",
            prompt: `[The user handed your screen back after your request: "${row.reason}".]${effectiveNote ? ` Their note: "${effectiveNote}".` : ""} Take a screenshot and continue the task.`,
            parentRunId: run.id,
          });
          delivered.add(run.id);
        }
      }
    }

    // 2. A run you interrupted by taking over continues.
    const interrupted = [
      ...new Set(ended.map((row) => row.interruptedRunId).filter(Boolean)),
    ] as string[];
    for (const runId of interrupted) {
      if (delivered.has(runId)) continue;
      const message = `[The user handed your screen back.]${effectiveNote ? ` Their note: "${effectiveNote}".` : ""} You may use the desktop again. Take a screenshot to see what changed, then continue.`;
      const session = this.sessions.get(runId);
      if (session) {
        const steered = await session.steer(`handback-${continuationRunId}`, message, {
          text: effectiveNote ?? "",
          variant: "hand_back",
        });
        if (steered) continue;
      }
      const [run] = await this.ctx.db.select().from(runs).where(eq(runs.id, runId));
      if (
        run &&
        !isRunActive(run.status) &&
        !this.sessions.find(run.chatId, run.teammateId, run.lane)
      ) {
        await enqueueRun(this.ctx, {
          id: continuationId(continuationRunId, run.id),
          chatId: run.chatId,
          teammateId: run.teammateId,
          trigger: "hand_back",
          prompt: `${message} Continue the task you were doing when the user took over.`,
          parentRunId: run.id,
        });
      }
    }
    await publishApp(this.ctx, { type: "takeovers" });
  }
}
