import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { CodeEntryResult, LeaseVersion, ScreenStatus } from "@open-bot/domain";
import type { CodeScreens } from "./code-screens";
import type { LeaseChange } from "./lease";
import { MAX_SLOTS, Screen, type ScreenDeps } from "./screens";

/** What the manager needs besides what it hands each screen. */
export interface ScreenManagerDeps extends ScreenDeps {
  workActive?: () => boolean;
  codeScreens?: CodeScreens;
}

export interface ScreenManagerOptions {
  /** Screens running at once. Starting another stops the one unused the longest. */
  maxRunning?: number;
  admissionMs?: number;
  /** A screen nobody has used or watched for this long stops. */
  idleMs?: number;
  now?: () => number;
}

/**
 * The teammates' screens on the shared computer, keyed by teammate id. A screen starts the first
 * time its teammate or you use it, and stops after a while unused; its browser profile stays on disk.
 */
export class ScreenManager extends EventEmitter<{
  lease: [string, LeaseChange, LeaseVersion];
  changed: [];
}> {
  private readonly screens = new Map<string, Screen>();
  /** Names this start of botd in lease versions. */
  private readonly leaseBoot = randomUUID();
  /** Counts lease changes on every screen, so a screen started again never counts from 0. */
  private leaseSeq = 0;
  private readonly starting = new Map<string, Promise<Screen>>();
  private readonly startingWaiters = new Map<string, { count: number; abort: AbortController }>();
  private readonly maxRunning: number;
  private readonly idleMs: number;
  private readonly now: () => number;
  private readonly admissionMs: number;
  private readonly waiters = new Set<() => void>();
  private readonly stopping = new Map<string, Promise<void>>();
  /** Screens someone is about to use, by teammate id: none of them is idle. */
  private readonly claims = new Map<string, number>();
  /** Counts, by teammate id, the times a screen may have become stoppable again (see `wake`). */
  private readonly freed = new Map<string, number>();

  constructor(
    private readonly deps: ScreenManagerDeps,
    options: ScreenManagerOptions = {},
  ) {
    super();
    this.maxRunning = options.maxRunning ?? 4;
    if (!Number.isInteger(this.maxRunning) || this.maxRunning < 1 || this.maxRunning > MAX_SLOTS)
      throw new Error("Invalid MAX_SCREENS");
    this.admissionMs = options.admissionMs ?? 120_000;
    this.idleMs = options.idleMs ?? 20 * 60_000;
    this.now = options.now ?? Date.now;
  }

  /** The last lease change on any screen: every lease read now includes it (`leaseVersionSchema`). */
  get leaseVersion(): LeaseVersion {
    return { boot: this.leaseBoot, seq: this.leaseSeq };
  }

  get(id: string): Screen | undefined {
    const screen = this.screens.get(id);
    return screen?.state === "running" ? screen : undefined;
  }

  list(): ScreenStatus[] {
    const active = [...this.screens.values()].map((screen) => screen.status());
    for (const id of this.deps.codeScreens?.ids ?? []) {
      if (!active.some((screen) => screen.id === id))
        active.push({
          id,
          state: "paused",
          browser: "stopped",
          lease: {
            kind: "user-code",
            since: new Date(this.now()).toISOString(),
            lastInputAt: new Date(this.now()).toISOString(),
            pausedForSafety: true,
          },
        });
    }
    return active;
  }

  codeAvailable(id: string): boolean {
    return this.deps.codeScreens?.available(id) ?? true;
  }

  async typeCode(
    id: string,
    input: { operationId: string; expectedSite: string; text: string; pressEnter: boolean },
  ) {
    const screen = this.get(id);
    if (!screen || !this.deps.codeScreens)
      return { status: "failed" as const, reason: "The screen is offline." };
    return this.deps.codeScreens.type(screen, input);
  }

  /** What became of a code entry whose answer was lost; see `CodeScreens.outcome`. */
  codeOutcome(id: string, operationId: string): Promise<CodeEntryResult> {
    if (!this.deps.codeScreens)
      return Promise.resolve({ status: "failed", reason: "The screen is offline." });
    return this.deps.codeScreens.outcome(id, operationId);
  }

  touch(screen: Screen): void {
    screen.lastUsedAt = this.now();
  }

  /** Whether any screen is starting, stopping, claimed, held or downloading. */
  get busy(): boolean {
    return (
      this.starting.size > 0 ||
      this.stopping.size > 0 ||
      this.claims.size > 0 ||
      [...this.screens.values()].some((s) => s.busy || s.lease.holder !== null)
    );
  }

  /** The teammate's screen, started if it isn't running. */
  ensure(id: string, signal?: AbortSignal): Promise<Screen> {
    signal?.throwIfAborted();
    const running = this.get(id);
    if (running) {
      this.touch(running);
      return Promise.resolve(running);
    }
    let pending = this.starting.get(id);
    if (!pending) {
      const abort = new AbortController();
      this.startingWaiters.set(id, { count: 0, abort });
      pending = this.startScreen(id, abort.signal).finally(() => {
        this.starting.delete(id);
        this.startingWaiters.delete(id);
        // Started, or failed and left a screen to stop: either way it may be the one to stop now.
        this.wake(id);
      });
      this.starting.set(id, pending);
    }
    const waiters = this.startingWaiters.get(id)!;
    waiters.count++;
    return new Promise<Screen>((resolve, reject) => {
      const abort = () => reject(signal!.reason);
      signal?.addEventListener("abort", abort, { once: true });
      pending.then(resolve, reject).finally(() => signal?.removeEventListener("abort", abort));
    }).finally(() => {
      waiters.count--;
      if (!waiters.count && this.starting.get(id) === pending)
        waiters.abort.abort(new Error("Screen request cancelled"));
    });
  }

  /**
   * Keep the teammate's screen from being stopped to make room or as idle while `use` runs, from
   * before it starts until `use` settles. A run claims its screen until it holds the lease, and a
   * takeover until you hold it, so a screen someone is waiting to take is never idle.
   */
  async claim<T>(id: string, use: () => Promise<T>): Promise<T> {
    this.claims.set(id, (this.claims.get(id) ?? 0) + 1);
    try {
      return await use();
    } finally {
      const count = this.claims.get(id)! - 1;
      if (count) this.claims.set(id, count);
      else {
        this.claims.delete(id);
        this.wake(id);
      }
    }
  }

  /**
   * Let every start waiting for a slot recheck: called whenever a slot frees or a screen may have
   * become idle (a start or stop settled, a lease changed hands, a claim ended, a download finished).
   * With `id`, that screen may have become stoppable again, so a start that already tried to stop it
   * may try once more; a failed stop alone never counts, so failing stops can't spin.
   */
  private wake(id?: string): void {
    if (id !== undefined) this.freed.set(id, this.freedCount(id) + 1);
    for (const waiter of [...this.waiters]) waiter();
  }

  private freedCount(id: string): number {
    return this.freed.get(id) ?? 0;
  }

  private freeSlot(): number {
    const used = new Set([...this.screens.values()].map((screen) => screen.slot));
    for (let slot = 0; slot < MAX_SLOTS; slot += 1) if (!used.has(slot)) return slot;
    throw new Error("Too many screens are running");
  }

  private async startScreen(id: string, signal?: AbortSignal): Promise<Screen> {
    const previous = this.screens.get(id);
    if (previous) {
      await this.stopScreen(previous).catch((error: unknown) => {
        if (this.get(id) !== previous) throw error;
      });
      // Its stop failed before tearing anything down, so it is still whole and running.
      const running = this.get(id);
      if (running) {
        this.touch(running);
        return running;
      }
    }
    // Waiters recheck after each wake; admission and the map reservation have no await between them.
    const deadline = Date.now() + this.admissionMs;
    // Screens this start tried to stop, with their `freed` count then: one is tried again only once
    // something may have made it stoppable again, so a failing stop can't spin.
    const tried = new Map<Screen, number>();
    while (this.screens.size >= this.maxRunning) {
      signal?.throwIfAborted();
      const idle = this.screenToStop(tried);
      if (idle) {
        // stopScreen() records it as stopping at once, so a start running alongside picks another.
        tried.set(idle, this.freedCount(idle.id));
        this.deps.log(`[screens] stopping ${idle.id} to make room`);
        await this.stopScreen(idle).catch((error: unknown) =>
          this.deps.log(`[screens] could not stop ${idle.id} to make room: ${String(error)}`),
        );
        continue;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0)
        throw new Error("All screen slots are busy. Try again when a screen is free.");
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          clearTimeout(timer);
          this.waiters.delete(done);
          signal?.removeEventListener("abort", abort);
          resolve();
        };
        const abort = () => {
          done();
          reject(signal!.reason);
        };
        const timer = setTimeout(done, remaining);
        this.waiters.add(done);
        signal?.addEventListener("abort", abort, { once: true });
      });
    }
    signal?.throwIfAborted();

    const screen = new Screen(id, this.freeSlot(), this.deps, this.now());
    this.screens.set(id, screen);
    this.deps.codeScreens?.attach(screen);
    screen.lease.on("change", (change) => {
      this.leaseSeq++;
      this.touch(screen);
      this.emit("lease", id, change, this.leaseVersion);
      this.wake(id);
    });
    screen.downloads.onDone = () => this.wake(id);
    // Taking over stops whatever the teammate was doing on this screen right away.
    screen.lease.on("preempted", () => screen.desktop.abortAll());
    this.emit("changed");
    this.deps.log(`[screens] starting ${id} on ${screen.display}`);
    try {
      await screen.start();
      signal?.throwIfAborted();
    } catch (error) {
      this.deps.log(`[screens] ${id} failed to start: ${String(error)}`);
      await this.stopScreen(screen);
      throw error;
    }
    this.touch(screen);
    this.emit("changed");
    return screen;
  }

  /** Whether nothing uses the screen: no lease holder, download, or claim, and no stop under way. */
  private idle(screen: Screen): boolean {
    return (
      screen.lease.holder === null &&
      !screen.busy &&
      !this.claims.has(screen.id) &&
      !this.stopping.has(screen.id)
    );
  }

  /**
   * The screen to stop when all slots are taken: first one whose stop failed after its processes
   * began to stop (nobody can use it, so finishing that stop is the way to get its slot back), then
   * an idle running one, preferring one nobody watches, then the one used least recently. Its
   * profile stays on disk.
   */
  private screenToStop(tried: Map<Screen, number>): Screen | undefined {
    return [...this.screens.values()]
      .filter(
        (screen) =>
          tried.get(screen) !== this.freedCount(screen.id) &&
          this.idle(screen) &&
          (screen.state === "running" ||
            (screen.state === "stopping" && !this.starting.has(screen.id))),
      )
      .sort(
        (a, b) =>
          Number(a.state === "running") - Number(b.state === "running") ||
          Number(a.viewers > 0) - Number(b.viewers > 0) ||
          a.lastUsedAt - b.lastUsedAt,
      )[0];
  }

  private stopScreen(screen: Screen): Promise<void> {
    let pending = this.stopping.get(screen.id);
    if (pending) return pending;
    if (this.screens.get(screen.id) !== screen) return Promise.resolve();
    // A stop that fails leaves the screen in the map: whole and running again if it failed before
    // tearing anything down, or stopping while processes it couldn't stop may hold its slot.
    pending = screen
      .stop()
      .then(() => {
        this.screens.delete(screen.id);
      })
      .finally(() => {
        this.stopping.delete(screen.id);
        this.emit("changed");
        // Either way a waiting start rechecks: a slot is free, or the screen is idle again.
        this.wake();
      });
    this.stopping.set(screen.id, pending);
    return pending;
  }

  /** The teammate is gone: stop its screen and delete its browser profile. */
  async forget(id: string): Promise<void> {
    await this.starting.get(id)?.catch(() => {});
    const screen = this.screens.get(id) ?? new Screen(id, -1, this.deps, this.now());
    if (this.screens.get(id) === screen) await this.stopScreen(screen);
    await screen.forget();
    // Its browser profile is gone, and with it any page a code was typed on.
    await this.deps.codeScreens?.forget(id);
  }

  releaseRun(runId: string): boolean {
    let released = false;
    for (const screen of this.screens.values())
      released = screen.lease.releaseRun(runId) || released;
    return released;
  }

  /** Time out leases, and stop screens nobody has used for a while. Watching alone doesn't count as use. */
  sweep(): void {
    const now = this.now();
    for (const screen of [...this.screens.values()]) {
      screen.lease.sweep();
      if (
        screen.state === "running" &&
        this.idle(screen) &&
        !this.deps.workActive?.() &&
        now - screen.lastUsedAt >= this.idleMs
      ) {
        this.deps.log(
          `[screens] stopping ${screen.id} after ${Math.round(this.idleMs / 60_000)} idle minutes`,
        );
        void this.stopScreen(screen).catch((error: unknown) =>
          this.deps.log(`[screens] shutdown failed: ${String(error)}`),
        );
      }
    }
  }

  async stopAll(): Promise<void> {
    if (this.starting.size) throw new Error("Screens are still starting");
    for (const screen of this.screens.values()) await this.stopScreen(screen);
  }
}
