import type { EgressRouter } from "@open-bot/egress/router";
import { createRouterClient } from "@orpc/server";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeScreens } from "./code-screens";
import { ScreenLease } from "./lease";
import type { PageChecker } from "./pages";
import { createRouter } from "./router";
import { ScreenManager } from "./screen-manager";
import { Screen, type ScreenDeps } from "./screens";

const deps = () =>
  ({
    supervisor: { state: () => "running" },
    cookies: {},
    desktopUser: { uid: 1001, gid: 1001, home: "/tmp/sleep-test-desktop", name: "desktop" },
    browserSandbox: false,
    socksPort: 1080,
    legacyProfile: "/tmp/unused",
    log: () => {},
  }) as unknown as ScreenDeps;
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("screen resource admission", () => {
  it("counts starting screens atomically and queues a third without evicting leased screens", async () => {
    const gates: (() => void)[] = [];
    vi.spyOn(Screen.prototype, "start").mockImplementation(async function (this: Screen) {
      await new Promise<void>((resolve) => gates.push(resolve));
      this.state = "running";
    });
    vi.spyOn(Screen.prototype, "stop").mockImplementation(async function (this: Screen) {
      this.state = "stopping";
    });
    vi.spyOn(Screen.prototype, "forget").mockResolvedValue();
    const manager = new ScreenManager(deps(), { maxRunning: 2 });
    // Taken the way a takeover takes one: claimed from before it starts until it is held.
    const take = (id: string) =>
      manager.claim(id, async () => {
        const screen = await manager.ensure(id);
        screen.lease.takeByUser();
        return screen;
      });
    const a = take("a"),
      b = take("b");
    const abort = new AbortController();
    const c = manager.ensure("c", abort.signal);
    const cancelled = expect(c).rejects.toThrow("cancelled");
    expect(manager.list()).toHaveLength(2);
    expect(gates).toHaveLength(2);
    gates.splice(0).forEach((resolve) => resolve());
    await Promise.all([a, b]);
    expect(manager.list()).toHaveLength(2);
    abort.abort(new Error("cancelled"));
    await cancelled;
    expect(manager.list()).toHaveLength(2);
    expect(Screen.prototype.stop).not.toHaveBeenCalled();
    await manager.stopAll();
  });

  it("bounds a queued request and shares starts without one cancellation cancelling another", async () => {
    vi.spyOn(Screen.prototype, "start").mockImplementation(async function (this: Screen) {
      this.state = "running";
    });
    vi.spyOn(Screen.prototype, "stop").mockResolvedValue();
    const manager = new ScreenManager(deps(), { maxRunning: 1, admissionMs: 20 });
    // Held, so it can't be stopped to make room.
    (await manager.ensure("a")).lease.takeByUser();
    const abort = new AbortController();
    const b = manager.ensure("b", abort.signal),
      shared = manager.ensure("b");
    const cancelled = expect(b).rejects.toThrow("cancelled");
    const timeout = expect(shared).rejects.toThrow("slots are busy");
    abort.abort(new Error("cancelled"));
    await cancelled;
    await timeout;
    expect(manager.list()).toHaveLength(1);
    await manager.stopAll();
  });

  it("makes room by stopping idle screens, unwatched and least recently used first, never a held one", async () => {
    let now = 0;
    vi.spyOn(Screen.prototype, "start").mockImplementation(async function (this: Screen) {
      this.state = "running";
    });
    const stopped: string[] = [];
    vi.spyOn(Screen.prototype, "stop").mockImplementation(async function (this: Screen) {
      this.state = "stopping";
      stopped.push(this.id);
    });
    // Idle screens free their slot right away, so a start never waits for one to idle out.
    const manager = new ScreenManager(deps(), { maxRunning: 4, admissionMs: 50, now: () => now });
    const held = await manager.ensure("held");
    now = 1;
    const watched = await manager.ensure("watched");
    now = 2;
    await manager.ensure("older");
    now = 3;
    await manager.ensure("newer");
    held.lease.takeByUser();
    watched.viewers = 1;

    now = 4;
    await manager.ensure("fifth");
    expect(stopped).toEqual(["older"]);
    expect(manager.get("held")).toBe(held);
    expect(manager.get("watched")).toBe(watched);
    expect(manager.get("older")).toBeUndefined();

    // Two at once each make their own room, and a screen holding a download is left alone.
    vi.spyOn(Screen.prototype, "busy", "get").mockImplementation(function (this: Screen) {
      return this.id === "fifth";
    });
    now = 5;
    await Promise.all([manager.ensure("sixth"), manager.ensure("seventh")]);
    expect(stopped).toEqual(["older", "newer", "watched"]);
    expect(
      manager
        .list()
        .map((screen) => screen.id)
        .sort(),
    ).toEqual(["fifth", "held", "seventh", "sixth"]);
    await manager.stopAll();
  });

  it("watching alone does not keep a screen alive, but a lease or download does", async () => {
    let now = 0;
    vi.spyOn(Screen.prototype, "start").mockImplementation(async function (this: Screen) {
      this.state = "running";
    });
    const stopped = vi.spyOn(Screen.prototype, "stop").mockResolvedValue();
    const manager = new ScreenManager(deps(), { maxRunning: 2, idleMs: 100, now: () => now });
    const passive = await manager.ensure("passive"),
      held = await manager.ensure("held");
    passive.viewers = 1;
    held.lease.takeByUser();
    now = 101;
    manager.sweep();
    await vi.waitFor(() => expect(manager.list()).toHaveLength(1));
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(manager.get("held")).toBe(held);
    await manager.stopAll();
  });
});

const A = "00000000-0000-4000-8000-00000000000a",
  B = "00000000-0000-4000-8000-00000000000b",
  C = "00000000-0000-4000-8000-00000000000c";

function startsRunning() {
  vi.spyOn(Screen.prototype, "start").mockImplementation(async function (this: Screen) {
    this.state = "running";
  });
}

/** A promise the test settles. */
function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Real `Screen.stop()` against a stand-in supervisor and cookie jar, each flush held by the test. */
function teardownDeps() {
  const flushes: ReturnType<typeof deferred>[] = [];
  const supervisor = {
    state: () => "running",
    isRunning: vi.fn(() => false),
    stop: vi.fn(async (_name: string) => {}),
  };
  const cookies = {
    flush: vi.fn(() => {
      const flush = deferred();
      flushes.push(flush);
      return flush.promise;
    }),
    detach: vi.fn(),
  };
  return { deps: { ...deps(), supervisor, cookies } as unknown as ScreenDeps, supervisor, flushes };
}

/** Starts screens and reports whether each has started yet, without awaiting it. */
function starter(manager: ScreenManager) {
  return (id: string) => {
    const started = { done: false, screen: manager.ensure(id) };
    void started.screen.then(
      () => (started.done = true),
      () => {},
    );
    return started;
  };
}

/** Starts that each wait for the test to settle them, by screen id. */
function gatedStarts() {
  const gates = new Map<string, ReturnType<typeof deferred>>();
  vi.spyOn(Screen.prototype, "start").mockImplementation(async function (this: Screen) {
    const gate = deferred();
    gates.set(this.id, gate);
    await gate.promise;
    this.state = "running";
  });
  return gates;
}

/** Stops that succeed unless `fail` throws, recorded in order by screen id. */
function stopsRecorded(fail?: (id: string, count: number) => void) {
  const stops: string[] = [];
  vi.spyOn(Screen.prototype, "stop").mockImplementation(async function (this: Screen) {
    this.state = "stopping";
    stops.push(this.id);
    fail?.(this.id, stops.filter((id) => id === this.id).length);
  });
  return stops;
}

/** Runs everything already due, so a start that can go ahead does, and one that can't is queued. */
const settle = () => vi.advanceTimersByTimeAsync(1);

describe("stopping a screen to make room", () => {
  it("never stops a screen a queued run is waiting to take", async () => {
    startsRunning();
    // Stops stay in progress until the test ends, the way a real one waits on the cookie flush.
    const stopped: string[] = [];
    const stopGate = deferred();
    vi.spyOn(Screen.prototype, "stop").mockImplementation(async function (this: Screen) {
      this.state = "stopping";
      stopped.push(this.id);
      await stopGate.promise;
    });
    vi.spyOn(Screen.prototype, "readPage").mockResolvedValue({
      url: "https://example.com/",
      title: "Example",
      text: "",
      truncated: false,
      links: [],
    });
    const acquiring = vi.spyOn(ScreenLease.prototype, "acquireForRun");
    const manager = new ScreenManager(deps(), { maxRunning: 2, admissionMs: 50 });
    const botd = createRouterClient(
      createRouter({
        screens: manager,
        egress: { noteDemand: () => {} } as unknown as EgressRouter,
        health: () => {
          throw new Error("unused");
        },
        pages: {} as PageChecker,
      }),
    );
    const ann = { teammateId: A, teammateName: "Ann" };
    const first = { runId: "first", ...ann },
      second = { runId: "second", ...ann };
    const a = await manager.ensure(A);
    (await manager.ensure(B)).lease.takeByUser();
    expect(await a.lease.acquireForRun(first)).toBe("ok");

    // A second run of the same teammate queues for the lease the first one holds.
    const read = botd.computer.read({ run: second });
    await vi.waitFor(() => expect(acquiring).toHaveBeenCalledWith(second));
    // The first run finishes, and another teammate's screen needs a slot before the queued run retries.
    manager.releaseRun(first.runId);
    const third = expect(manager.ensure(C)).rejects.toThrow("slots are busy");
    try {
      expect(await read).toMatchObject({ ok: true, url: "https://example.com/" });
      expect(stopped).toEqual([]);
      expect(manager.get(A)).toBe(a);
      expect(a.lease.holder).toMatchObject({ runId: second.runId });
      await third;
    } finally {
      stopGate.resolve();
    }
    await manager.stopAll();
  });

  it("leaves a claimed screen to its claim in the idle sweep too", async () => {
    let now = 0;
    startsRunning();
    const stopped = vi.spyOn(Screen.prototype, "stop").mockResolvedValue();
    const manager = new ScreenManager(deps(), { maxRunning: 2, idleMs: 100, now: () => now });
    await manager.ensure(A);
    const release = deferred();
    const claimed = manager.claim(A, () => release.promise);
    now = 101;
    manager.sweep();
    expect(stopped).not.toHaveBeenCalled();
    release.resolve();
    await claimed;
    manager.sweep();
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it("keeps a screen whose stop failed before tearing anything down, and stops it on a later try", async () => {
    startsRunning();
    const { deps: screenDeps, supervisor, flushes } = teardownDeps();
    const manager = new ScreenManager(screenDeps, { maxRunning: 1, admissionMs: 50 });
    const a = await manager.ensure(A);
    const second = expect(manager.ensure(B)).rejects.toThrow("slots are busy");
    await vi.waitFor(() => expect(flushes).toHaveLength(1));
    // Taking it over while it stops gets it back once the stop fails (claimed until held, as
    // `leases.take` does), so the waiting start has nothing it may stop and gives up.
    const again = manager.claim(A, async () => {
      const screen = await manager.ensure(A);
      screen.lease.takeByUser();
      return screen;
    });
    flushes[0]!.reject(new Error("disk full"));
    await second;
    expect(await again).toBe(a);
    expect(manager.get(A)).toBe(a);
    expect(supervisor.stop).not.toHaveBeenCalled();

    // Handed back, and once the cookie jar saves again, the next start stops it and takes its slot.
    a.lease.releaseByUser();
    const third = manager.ensure(C);
    await vi.waitFor(() => expect(flushes).toHaveLength(2));
    flushes[1]!.resolve();
    await third;
    expect(manager.list().map((screen) => screen.id)).toEqual([C]);
    expect(supervisor.stop).toHaveBeenCalledTimes(5);
  });

  it("keeps the slot of a screen whose processes outlived its stop, and retries the stop on the next start", async () => {
    startsRunning();
    const { deps: screenDeps, supervisor, flushes } = teardownDeps();
    const manager = new ScreenManager(screenDeps, { maxRunning: 1, admissionMs: 50 });
    await manager.ensure(A);
    supervisor.stop.mockRejectedValueOnce(new Error("Process groups did not exit after SIGKILL"));
    const second = expect(manager.ensure(B)).rejects.toThrow("slots are busy");
    await vi.waitFor(() => expect(flushes).toHaveLength(1));
    flushes[0]!.resolve();
    await second;
    // Its browser may still be running, so its slot isn't handed to another screen.
    expect(manager.list().map((screen) => [screen.id, screen.state])).toEqual([[A, "stopping"]]);

    const third = manager.ensure(C);
    await vi.waitFor(() => expect(flushes).toHaveLength(2));
    flushes[1]!.resolve();
    await third;
    expect(manager.list().map((screen) => screen.id)).toEqual([C]);
  });

  it("stops a browser that doesn't exit after closing, instead of leaving its screen stopping", async () => {
    vi.useFakeTimers();
    startsRunning();
    const { deps: screenDeps, supervisor, flushes } = teardownDeps();
    // Chromium answers Browser.close but never exits.
    supervisor.isRunning.mockReturnValue(true);
    const manager = new ScreenManager(screenDeps, { maxRunning: 1 });
    const a = await manager.ensure(A);
    Object.assign(a, { cdp: { isOpen: true, send: vi.fn(async () => ({})) } });
    const second = manager.ensure(B);
    await vi.waitFor(() => expect(flushes).toHaveLength(1));
    flushes[0]!.resolve();
    await vi.advanceTimersByTimeAsync(11_000);
    await second;
    expect(supervisor.stop).toHaveBeenCalledWith(`${A.slice(0, 8)}/chromium`);
    expect(manager.list().map((screen) => screen.id)).toEqual([B]);
  });

  it("wakes a queued start as soon as a screen can be stopped: a lease handed back, a claim ended, a download done", async () => {
    // Fake timers: the admission deadline can't fire, so only a wake lets a queued start through.
    vi.useFakeTimers();
    startsRunning();
    const stopped: string[] = [];
    vi.spyOn(Screen.prototype, "stop").mockImplementation(async function (this: Screen) {
      this.state = "stopping";
      stopped.push(this.id);
    });
    const manager = new ScreenManager(deps(), { maxRunning: 1, admissionMs: 60_000 });
    const start = starter(manager);

    const a = await manager.ensure(A);
    a.lease.takeByUser();
    const b = start(B);
    await settle();
    expect(b.done).toBe(false);
    a.lease.releaseByUser();
    await settle();
    expect(b.done).toBe(true);
    expect(stopped).toEqual([A]);

    const release = deferred();
    const claimed = manager.claim(B, () => release.promise);
    const c = start(C);
    await settle();
    expect(c.done).toBe(false);
    release.resolve();
    await claimed;
    await settle();
    expect(c.done).toBe(true);
    expect(stopped).toEqual([A, B]);

    const screenC = await c.screen;
    screenC.downloads.handle({ method: "Browser.downloadWillBegin", params: { guid: "report" } });
    const again = start(A);
    await settle();
    expect(again.done).toBe(false);
    screenC.downloads.handle({
      method: "Browser.downloadProgress",
      params: { guid: "report", state: "completed" },
    });
    await settle();
    expect(again.done).toBe(true);
    expect(stopped).toEqual([A, B, C]);
    await manager.stopAll();
  });

  it("wakes a queued start when another screen finishes starting, which is idle until someone uses it", async () => {
    vi.useFakeTimers();
    const gates = gatedStarts();
    const stops = stopsRecorded();
    const manager = new ScreenManager(deps(), { maxRunning: 1, admissionMs: 60_000 });
    const start = starter(manager);
    const a = start(A);
    await settle();
    const b = start(B);
    await settle();
    expect(b.done).toBe(false);
    gates.get(A)!.resolve();
    await settle();
    expect(a.done).toBe(true);
    expect(stops).toEqual([A]);
    gates.get(B)!.resolve();
    await settle();
    expect(b.done).toBe(true);
    await manager.stopAll();
  });

  it("wakes a queued start once a failed start whose screen couldn't stop has settled, to retry that stop", async () => {
    vi.useFakeTimers();
    const gates = gatedStarts();
    // The first stop, right after the start fails, fails too, so the screen keeps its slot.
    const stops = stopsRecorded((id, count) => {
      if (id === A && count === 1) throw new Error("Process groups did not exit after SIGKILL");
    });
    const manager = new ScreenManager(deps(), { maxRunning: 1, admissionMs: 60_000 });
    const start = starter(manager);
    const a = start(A);
    await settle();
    const b = start(B);
    await settle();
    gates.get(A)!.reject(new Error("Xvfb did not start"));
    await settle();
    await expect(a.screen).rejects.toThrow();
    expect(stops).toEqual([A, A]);
    gates.get(B)!.resolve();
    await settle();
    expect(b.done).toBe(true);
    expect(manager.list().map((screen) => screen.id)).toEqual([B]);
    await manager.stopAll();
  });

  it("tries a screen again once its download that stopped the first try is done, but not a stop that just failed", async () => {
    startsRunning();
    const { deps: screenDeps, flushes } = teardownDeps();
    const manager = new ScreenManager(screenDeps, { maxRunning: 1, admissionMs: 60_000 });
    const a = await manager.ensure(A);
    const b = starter(manager)(B);
    await vi.waitFor(() => expect(flushes).toHaveLength(1));
    // A download starts while its cookies save, so the stop gives up and A keeps running.
    a.downloads.handle({ method: "Browser.downloadWillBegin", params: { guid: "report" } });
    flushes[0]!.resolve();
    await vi.waitFor(() => expect(a.state).toBe("running"));
    expect(b.done).toBe(false);
    expect(flushes).toHaveLength(1);

    a.downloads.handle({
      method: "Browser.downloadProgress",
      params: { guid: "report", state: "completed" },
    });
    await vi.waitFor(() => expect(flushes).toHaveLength(2));
    // A stop that fails again, with nothing else changing, isn't retried by the same start.
    flushes[1]!.reject(new Error("disk full"));
    await vi.waitFor(() => expect(a.state).toBe("running"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(flushes).toHaveLength(2);
    expect(b.done).toBe(false);

    // A lease handed back is another chance, and this time the stop goes through.
    a.lease.takeByUser();
    a.lease.releaseByUser();
    await vi.waitFor(() => expect(flushes).toHaveLength(3));
    flushes[2]!.resolve();
    await vi.waitFor(() => expect(b.done).toBe(true));
    expect(manager.list().map((screen) => screen.id)).toEqual([B]);
  });

  it("drops a forgotten screen's code protection, so it is never restored paused", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-forget-"));
    try {
      await writeFile(join(dir, "00000000-0000-4000-8000-000000000009"), "");
      const codeScreens = new CodeScreens(dir);
      await codeScreens.load();
      vi.spyOn(Screen.prototype, "forget").mockResolvedValue();
      const manager = new ScreenManager({ ...deps(), codeScreens }, { maxRunning: 1 });
      expect(manager.list()).toMatchObject([
        { id: "00000000-0000-4000-8000-000000000009", state: "paused" },
      ]);
      await manager.forget("00000000-0000-4000-8000-000000000009");
      expect(manager.list()).toEqual([]);
      expect(await readdir(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("lease versions", () => {
  it("numbers every lease change on any screen, and counts on when a screen starts again", async () => {
    startsRunning();
    vi.spyOn(Screen.prototype, "stop").mockImplementation(async function (this: Screen) {
      this.state = "stopping";
    });
    vi.spyOn(Screen.prototype, "forget").mockResolvedValue();
    const manager = new ScreenManager(deps(), { maxRunning: 2 });
    const seen: { screenId: string; kind: string | undefined; seq: number }[] = [];
    manager.on("lease", (screenId, change, version) => {
      expect(version.boot).toBe(manager.leaseVersion.boot);
      seen.push({ screenId, kind: change.holder?.kind, seq: version.seq });
    });
    expect(manager.leaseVersion.seq).toBe(0);

    const a = await manager.ensure("a");
    const b = await manager.ensure("b");
    a.lease.takeByUser();
    b.lease.takeByUser();
    a.lease.releaseByUser();
    expect(manager.leaseVersion.seq).toBe(3);
    await manager.forget("a");
    (await manager.ensure("a")).lease.takeByUser();

    expect(seen).toEqual([
      { screenId: "a", kind: "user", seq: 1 },
      { screenId: "b", kind: "user", seq: 2 },
      { screenId: "a", kind: undefined, seq: 3 },
      { screenId: "a", kind: "user", seq: 4 },
    ]);
    expect(manager.leaseVersion.seq).toBe(4);
    // Each start of botd has its own name, so a restarted one is never mistaken for an old one.
    expect(new ScreenManager(deps()).leaseVersion.boot).not.toBe(manager.leaseVersion.boot);
  });
});
