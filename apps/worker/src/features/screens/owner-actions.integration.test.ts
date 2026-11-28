import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { botdContract } from "@open-bot/api/botd";
import { screenTakeovers, teammates } from "@open-bot/db";
import { testDatabase, testDatabaseServer } from "@open-bot/db/testing";
import type { LeaseHolder, LeaseReleaseReason } from "@open-bot/domain";
import { call } from "@orpc/server";
import { and, eq, ne, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { ComputerClient } from "../../computer/client";
import { ComputerLifecycle } from "../../computer/lifecycle";
import type { Context } from "../../context";
import type { Logger } from "../../logger";
import { SessionRegistry } from "../../runs/registry";
import { screenRoutes } from "./routes";
import { withOwnerScreenLock } from "./screen-lock";
import { ScreenOperationService } from "./screen-operations";
import { TakeoverService } from "./takeovers";

// Your own actions on a screen, through the worker's routes, against a stand-in computer that
// tells the worker about every lease change the moment it makes it, like botd. The page shows who
// holds a screen from those changes, so it offers "Take over" while a hand-back is still finishing,
// and "Hand back" while a take-over is. Pressing it then must wait for the other to finish, never
// answer "The screen is busy".

const since = "2026-11-28T00:00:00.000Z";
const OWNER = { kind: "user", since, lastInputAt: since } as const;
const NOTE = "Only nonstop flights, window seat";
/** As in the other takeover suites: lease events can take over 1 s when every suite runs at once. */
const SETTLED = { timeout: 4_000 };

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function pathOf(procedure: { "~orpc": { route: { path?: string } } }): string {
  return procedure["~orpc"].route.path!;
}

/** A point a call stops at until the test lets it go on. */
function gate() {
  let arrive!: () => void;
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return {
    reached,
    open,
    async pass() {
      arrive();
      await opened;
    },
  };
}

/**
 * `versions`: numbers its lease changes, as botd does since it sends `LeaseVersion`. Without them it
 * is a botd from before, still deployed while the worker deploys first.
 */
async function computerStandIn(screenId: string, { versions = true } = {}) {
  let seq = 0;
  const version = () => (versions ? { version: { boot: "boot-1", seq } } : {});
  const state = {
    owner: false,
    /** `GET /health` fails, as when botd can't be reached. */
    healthDown: false,
    /** Runs after botd changed the lease and told the worker, before it answers the call. */
    beforeAnswer: {} as { take?: () => Promise<void>; release?: () => Promise<void> },
    /**
     * Holds back the events botd sends from now on, in order, until `sendHeldEvents()`: botd sends
     * them on its event socket and answers on another connection, so they can arrive after the
     * answer to the call that caused them, and after later calls' answers too.
     */
    holdEvents: false,
    /** How many times the worker asked botd who holds each screen. */
    healthRequests: 0,
  };
  const lease = (): LeaseHolder => (state.owner ? OWNER : null);
  const connected = new Set<WebSocket>();
  const held: string[] = [];
  const send = (event: unknown) => {
    for (const ws of connected) ws.send(JSON.stringify(event));
  };
  const broadcast = (event: unknown) => {
    if (state.holdEvents) held.push(JSON.stringify(event));
    else send(event);
  };
  /** Sends the first `count` events held back (all by default), in order. */
  const sendHeldEvents = (count = held.length) => {
    if (count >= held.length) state.holdEvents = false;
    for (const event of held.splice(0, count)) for (const ws of connected) ws.send(event);
  };
  /** One lease change, numbered like botd's, told to the worker. */
  const change = (owner: boolean, reason: string) => {
    state.owner = owner;
    seq++;
    broadcast({ type: "lease", screenId, holder: lease(), reason, ...version() });
  };
  const health = () => ({
    ok: true,
    bootedAt: since,
    agent: "running",
    screens: [{ id: screenId, state: "running", browser: "running", lease: lease() }],
    egress: { mode: "off", agentOnline: false, tunnelConnected: false },
    ...(versions && { leaseVersion: version().version }),
  });
  const routes: Record<string, () => Promise<unknown>> = {
    [pathOf(botdContract.leases.take)]: async () => {
      const previous = lease();
      if (!state.owner) change(true, previous ? "preempted" : "acquired");
      await state.beforeAnswer.take?.();
      return { previous, holder: lease(), ...version() };
    },
    [pathOf(botdContract.leases.release)]: async () => {
      const released = state.owner;
      if (released) change(false, "handed_back");
      await state.beforeAnswer.release?.();
      return { released, holder: lease(), ...version() };
    },
  };
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request);
    const path = new URL(request.url!, "http://botd").pathname;
    const handler =
      request.method === "GET" && path === "/health"
        ? async () => {
            state.healthRequests++;
            return health();
          }
        : request.method === "POST"
          ? routes[path]
          : undefined;
    const down = state.healthDown && path === "/health";
    const body =
      handler && !down
        ? await handler()
        : down
          ? { error: "unavailable", code: "SERVICE_UNAVAILABLE" }
          : { error: "not found", code: "NOT_FOUND" };
    response.writeHead(down ? 503 : handler ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) =>
    sockets.handleUpgrade(request, socket, head, (ws) => {
      connected.add(ws);
      ws.send(JSON.stringify({ type: "lease", screenId, holder: lease(), ...version() }));
      ws.send(JSON.stringify({ type: "health", health: health() }));
    }),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        for (const ws of connected) ws.terminate();
        server.close(() => resolve());
      }),
  );
  let marks = 0;
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    state,
    sendHeldEvents,
    /** botd lets the screen go on its own: after you were idle or disconnected. */
    release: (reason: Exclude<LeaseReleaseReason, "handed_back">) => change(false, reason),
    /**
     * A run takes another screen. Sent past any held events, so once the worker shows it, it has
     * applied every event sent before.
     */
    mark: () => {
      const runId = `mark-${++marks}`;
      send({
        type: "lease",
        screenId: MARK_SCREEN,
        holder: {
          kind: "run",
          runId,
          teammateId: MARK_SCREEN,
          teammateName: "Mark",
          since,
          lastActionAt: since,
        },
        reason: "acquired",
      });
      return runId;
    },
  };
}

/** A screen no test acts on, which the stand-in's `mark()` gives a run. */
const MARK_SCREEN = "0d5e8f90-1b2c-4d5e-8f90-123456789abc";

function logger(): Logger {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => log };
  return log;
}

const url = testDatabaseServer();
describe.skipIf(!url)("your actions on a screen wait for each other", () => {
  const database = testDatabase(url);
  const { pool, db } = database;
  beforeAll(async () => {
    await database.create();
  });
  afterAll(async () => {
    await database.drop();
  });

  /**
   * `lifecycle`: the computer's sleep and wake is on, so the worker's copy of who holds each screen
   * answers `fetchHealth()` outside a call that woke the computer, as on Railway. `versions`: see
   * `computerStandIn`. `releaseCheckWaitMs`: how long the check after a release waits its turn.
   */
  async function setUp({
    lifecycle = false,
    versions = true,
    releaseCheckWaitMs,
  }: { lifecycle?: boolean; versions?: boolean; releaseCheckWaitMs?: number } = {}) {
    const [teammate] = await db
      .insert(teammates)
      .values({ name: "Rex", slug: `rex-${randomUUID()}`, role: "Test", color: "#123456" })
      .returning();
    const screenId = teammate!.id;
    const botd = await computerStandIn(screenId, { versions });
    const computer = new ComputerClient(botd.url, "secret", logger());
    cleanup.push(() => computer.stop());
    // Real, with nothing behind its hooks: it only decides what runs in a woken computer's scope.
    const sleepWake = new ComputerLifecycle(lifecycle, {
      wake: async () => true,
      restore: async () => {},
      quiesce: async () => false,
      pause: () => {},
      renew: async () => {},
      busy: () => true,
      changed: () => {},
      warn: () => {},
    });
    cleanup.push(() => sleepWake.stop());
    computer.lifecycle = sleepWake;
    const ctx = {
      db,
      pool,
      computer,
      events: new EventEmitter(),
      log: logger(),
    } as unknown as Context;
    const takeovers = new TakeoverService(ctx, new SessionRegistry(), { releaseCheckWaitMs });
    cleanup.push(() => takeovers.stop());
    const routes = screenRoutes(
      ctx,
      { findTeammate: async (id) => ({ id }) },
      takeovers,
      new ScreenOperationService(ctx, takeovers),
    );
    computer.start();
    await vi.waitFor(() => expect(computer.online).toBe(true), SETTLED);
    const context = { context: { path: "/internal/screens" } };
    /** As the worker's API runs a procedure that works on the computer: in a woken computer's scope. */
    const woken = <T>(procedure: () => Promise<T>) => sleepWake.run("test", procedure);
    return {
      ctx,
      screenId,
      botd,
      computer,
      takeovers,
      take: () => woken(() => call(routes.screens.take, { screenId }, context)),
      handBack: (note: string | null) =>
        woken(() => call(routes.screens.handBack, { screenId, note, clearCode: false }, context)),
      dismiss: (takeoverId: string) => call(routes.takeovers.dismiss, { takeoverId }, context),
      /** Settles once the worker has applied every event botd sent before. */
      applied: async () => {
        const runId = botd.mark();
        await vi.waitFor(
          () => expect(computer.lease(MARK_SCREEN)).toMatchObject({ runId }),
          SETTLED,
        );
      },
      /** Settles once no action on the screen is in flight or waiting its turn. */
      settled: () => withOwnerScreenLock(ctx, screenId, async () => {}),
      /** A teammate's request to take over this screen, as `request_takeover` records it. */
      request: async () => {
        const [row] = await db
          .insert(screenTakeovers)
          .values({ screenId, status: "requested", reason: "Sign in" })
          .returning();
        return row!.id;
      },
      rows: () =>
        db
          .select()
          .from(screenTakeovers)
          .where(eq(screenTakeovers.screenId, screenId))
          .orderBy(screenTakeovers.createdAt),
      /** The worker sees this holder on the screen, as the page does from the lease event. */
      seen: (owner: boolean) =>
        vi.waitFor(() => expect(computer.lease(screenId)).toEqual(owner ? OWNER : null), SETTLED),
    };
  }

  /**
   * Settles once `action` waits on another connection's lock in this suite's database (or ended
   * without waiting), so the test knows the second action got there before the first finished.
   */
  async function waitingOrDone(action: Promise<unknown>, count = 1) {
    let settled = false;
    void action.then(
      () => (settled = true),
      () => (settled = true),
    );
    await vi.waitFor(async () => {
      if (settled) return;
      const { rows } = await db.execute<{ waiting: number }>(
        sql`select count(*)::int as waiting from pg_locks
            where locktype = 'advisory' and not granted
              and database = (select oid from pg_database where datname = current_database())`,
      );
      expect(rows[0]!.waiting).toBeGreaterThanOrEqual(count);
    }, SETTLED);
  }

  /** Holds the screen's lock, as an action in flight there does, until `release()`. */
  async function holdScreen(ctx: Context, screenId: string) {
    const holding = gate();
    const done = withOwnerScreenLock(ctx, screenId, holding.pass);
    // A test that fails while holding it still lets it go.
    cleanup.push(async () => {
      holding.open();
      await done;
    });
    await holding.reached;
    return {
      release: async () => {
        holding.open();
        await done;
      },
    };
  }

  it("takes over when you press it while your hand-back is still finishing", async () => {
    const { botd, take, handBack, rows, seen } = await setUp();
    await take();
    await seen(true);

    // botd has let go and told the worker, so the page offers "Take over", but the worker is still
    // finishing the hand-back.
    const releasing = gate();
    botd.state.beforeAnswer.release = releasing.pass;
    const handingBack = handBack(NOTE);
    await releasing.reached;
    await seen(false);

    const taking = take();
    await waitingOrDone(taking);
    releasing.open();
    await handingBack;
    await expect(taking).resolves.toEqual({ ok: true });

    expect(botd.state.owner).toBe(true);
    expect(await rows()).toMatchObject([
      { status: "ended", endReason: "handed_back", note: NOTE },
      { status: "active" },
    ]);
  });

  it("hands back when you press it while your take-over is still finishing", async () => {
    const { botd, take, handBack, rows, seen } = await setUp();
    // botd has given you the screen and told the worker, so the page offers "Hand back", but the
    // worker hasn't recorded the takeover yet.
    const taking = gate();
    botd.state.beforeAnswer.take = taking.pass;
    const takingOver = take();
    await taking.reached;
    await seen(true);

    const handingBack = handBack(NOTE);
    await waitingOrDone(handingBack);
    taking.open();
    await takingOver;
    await expect(handingBack).resolves.toEqual({ ok: true });

    expect(botd.state.owner).toBe(false);
    expect(await rows()).toMatchObject([{ status: "ended", endReason: "handed_back", note: NOTE }]);
  });

  it("takes over once when you press it twice, as from two tabs", async () => {
    const { botd, take, rows, seen } = await setUp();
    const first = gate();
    botd.state.beforeAnswer.take = first.pass;
    const once = take();
    await first.reached;
    await seen(true);
    botd.state.beforeAnswer.take = undefined;

    const again = take();
    await waitingOrDone(again);
    first.open();
    await expect(once).resolves.toEqual({ ok: true });
    await expect(again).resolves.toEqual({ ok: true });

    expect(botd.state.owner).toBe(true);
    expect(await rows()).toMatchObject([{ status: "active" }]);
  });

  for (const lifecycle of [false, true])
    it(`shows the screen free once your hand-back answers, before botd's late event${lifecycle ? ", with sleep and wake on" : ""}`, async () => {
      const { screenId, botd, computer, take, handBack, rows, seen, applied } = await setUp({
        lifecycle,
      });
      await take();
      await seen(true);
      const changes: LeaseHolder[] = [];
      computer.on("lease", (id, holder) => id === screenId && changes.push(holder));

      // botd's "you let go" comes after its answer, as when its event socket is slower.
      botd.state.holdEvents = true;
      await handBack(NOTE);
      // The page reads who holds the screen from the worker's copy right after the hand-back: it
      // must not say you still do, or the page offers your controls again and opens a control
      // connection botd refuses.
      expect(computer.lease(screenId)).toBeNull();
      expect(computer.health?.screens[0]?.lease).toBeNull();
      expect(changes).toEqual([null]);

      // The late event is one the copy already includes.
      botd.sendHeldEvents();
      await applied();
      expect(changes).toEqual([null]);
      expect(computer.lease(screenId)).toBeNull();
      expect(await rows()).toMatchObject([
        { status: "ended", endReason: "handed_back", note: NOTE },
      ]);
    });

  for (const lifecycle of [false, true])
    it(`keeps the takeover you just started when your hand-back's release event arrives late${lifecycle ? ", with sleep and wake on" : ""}`, async () => {
      const { screenId, botd, computer, take, handBack, rows, seen, applied } = await setUp({
        lifecycle,
      });
      await take();
      await seen(true);

      // botd tells the worker it let go only after it answered the hand-back and the take-over
      // queued behind it, as when its event socket is slower than the calls.
      botd.state.holdEvents = true;
      await handBack(NOTE);
      await take();
      expect(await rows()).toMatchObject([
        { status: "ended", endReason: "handed_back", note: NOTE },
        { status: "active" },
      ]);
      const asked = botd.state.healthRequests;
      const changes: LeaseHolder[] = [];
      computer.on("lease", (id, holder) => id === screenId && changes.push(holder));
      // The late "you let go" event, then the take-over's "you hold it" event.
      botd.sendHeldEvents();
      await applied();

      // botd numbered them, so the worker's copy knew both were older than the take-over's answer:
      // it never showed the screen free, and nothing had to ask botd.
      expect(changes).toEqual([]);
      expect(computer.lease(screenId)).toEqual(OWNER);
      expect(computer.health?.screens[0]?.lease).toEqual(OWNER);
      expect(botd.state.healthRequests).toBe(asked);
      expect(botd.state.owner).toBe(true);
      expect(await rows()).toMatchObject([
        { status: "ended", endReason: "handed_back", note: NOTE },
        { status: "active" },
      ]);
    });

  for (const lifecycle of [false, true])
    it(`asks a botd that doesn't number its changes before ending a takeover on its late event${lifecycle ? ", with sleep and wake on" : ""}`, async () => {
      const { botd, takeovers, take, handBack, rows, seen, settled } = await setUp({
        lifecycle,
        versions: false,
      });
      await take();
      await seen(true);
      botd.state.holdEvents = true;
      await handBack(NOTE);
      await take();
      const asked = botd.state.healthRequests;

      // Only the late "you let go": the worker's copy now says the screen is free.
      botd.sendHeldEvents(1);
      await seen(false);
      // The check asks botd itself, under the screen's lock: the copy is the event's word.
      await vi.waitFor(() => expect(botd.state.healthRequests).toBeGreaterThan(asked), SETTLED);
      await settled();
      expect(await rows()).toMatchObject([{ status: "ended" }, { status: "active" }]);
      // So does the 30-second check.
      await takeovers.reconcile();
      expect(await rows()).toMatchObject([{ status: "ended" }, { status: "active" }]);

      botd.sendHeldEvents();
      await seen(true);
      expect(botd.state.owner).toBe(true);
      expect(await rows()).toMatchObject([
        { status: "ended", endReason: "handed_back", note: NOTE },
        { status: "active" },
      ]);
    });

  it("ends a takeover with botd's reason when botd can't be asked who holds the screen", async () => {
    const { ctx, botd, take, rows, seen, settled } = await setUp({ versions: false });
    await take();
    await seen(true);
    botd.state.healthDown = true;
    botd.release("user_idle");
    await seen(false);
    await vi.waitFor(
      async () => expect(await rows()).toMatchObject([{ status: "ended" }]),
      SETTLED,
    );
    await settled();
    expect(await rows()).toMatchObject([{ status: "ended", endReason: "user_idle" }]);
    expect(ctx.log.warn).toHaveBeenCalledWith(
      "could not ask the computer who holds a screen it says you let go",
      expect.objectContaining({ error: expect.any(String) }),
    );
  });

  it("keeps botd's reason for the 30-second check when the screen stays busy", async () => {
    const { ctx, screenId, botd, takeovers, take, rows, seen } = await setUp({
      releaseCheckWaitMs: 50,
    });
    await take();
    await seen(true);
    // A code typing there holds the screen longer than the check waits.
    const typing = await holdScreen(ctx, screenId);
    botd.release("user_disconnected");
    await seen(false);
    await vi.waitFor(
      () =>
        expect(ctx.log.info).toHaveBeenCalledWith(
          "left a released screen to the 30-second check: it is busy",
          { screenId },
        ),
      SETTLED,
    );
    await typing.release();
    expect(await rows()).toMatchObject([{ status: "active" }]);

    await takeovers.reconcile();
    expect(await rows()).toMatchObject([{ status: "ended", endReason: "user_disconnected" }]);
  });

  it("ends the takeover botd let go before you took over again, with its reason", async () => {
    const { ctx, screenId, botd, take, rows, seen, settled } = await setUp();
    await take();
    await seen(true);
    const busy = await holdScreen(ctx, screenId);
    // You press "Take over" just as botd lets the screen go after you were idle, so the take-over
    // is first in line, ahead of the check of that release.
    const taking = take();
    await waitingOrDone(taking);
    botd.release("user_idle");
    await seen(false);
    await waitingOrDone(new Promise(() => {}), 2);
    await busy.release();
    await expect(taking).resolves.toEqual({ ok: true });
    await settled();

    expect(botd.state.owner).toBe(true);
    expect(await rows()).toMatchObject([
      { status: "ended", endReason: "user_idle" },
      { status: "active" },
    ]);
  });

  it("tells the teammate control came back on its own when you hand back just after", async () => {
    const { ctx, screenId, botd, handBack, take, rows, seen, settled } = await setUp();
    await take();
    await seen(true);
    const busy = await holdScreen(ctx, screenId);
    const handingBack = handBack(NOTE);
    await waitingOrDone(handingBack);
    botd.release("user_idle");
    await seen(false);
    await busy.release();
    await expect(handingBack).resolves.toEqual({ ok: true });
    await settled();

    expect(await rows()).toMatchObject([{ status: "ended", endReason: "user_idle", note: NOTE }]);
  });

  it("finishes a check in flight when the worker stops, and starts none after", async () => {
    const { ctx, screenId, botd, takeovers, take, rows, seen } = await setUp();
    await take();
    await seen(true);
    const busy = await holdScreen(ctx, screenId);
    botd.release("user_idle");
    await seen(false);
    // The check waits for the screen's lock.
    await waitingOrDone(new Promise(() => {}));
    let stopped = false;
    const stopping = takeovers.stop().then(() => (stopped = true));
    await Promise.resolve();
    expect(stopped).toBe(false);
    await busy.release();
    await stopping;
    expect(await rows()).toMatchObject([{ status: "ended", endReason: "user_idle" }]);

    await take();
    await seen(true);
    botd.release("user_idle");
    await seen(false);
    await takeovers.stop();
    expect(await rows()).toMatchObject([{ status: "ended" }, { status: "active" }]);
  });

  it("dismisses a teammate's request you haven't taken over", async () => {
    const { dismiss, request, rows } = await setUp();
    const requestId = await request();
    await expect(dismiss(requestId)).resolves.toEqual({ ok: true, dismissed: true });
    // Pressed again, from another tab: it is still dismissed.
    await expect(dismiss(requestId)).resolves.toEqual({ ok: true, dismissed: true });
    expect(await rows()).toMatchObject([{ status: "dismissed" }]);
  });

  it("says a request was taken over when you dismiss it while your take-over is finishing", async () => {
    const { botd, take, dismiss, request, rows, seen, handBack } = await setUp();
    const requestId = await request();
    const taking = gate();
    botd.state.beforeAnswer.take = taking.pass;
    const takingOver = take();
    await taking.reached;
    await seen(true);

    const dismissing = dismiss(requestId);
    await waitingOrDone(dismissing);
    taking.open();
    await takingOver;
    await expect(dismissing).resolves.toEqual({ ok: true, dismissed: false });
    expect(await rows()).toMatchObject([{ status: "active" }]);

    // Handed back since, it still can't be dismissed.
    await handBack(null);
    await expect(dismiss(requestId)).resolves.toEqual({ ok: true, dismissed: false });
    expect(await rows()).toMatchObject([{ status: "ended" }]);
  });

  it("hands back while the worker's 30-second check is looking at the screen", async () => {
    const { screenId, botd, computer, takeovers, take, handBack, rows, seen } = await setUp();
    await take();
    await seen(true);
    // Only this screen has an active takeover, so the check looks at this one first.
    await db
      .update(screenTakeovers)
      .set({ status: "ended", endedAt: new Date() })
      .where(and(eq(screenTakeovers.status, "active"), ne(screenTakeovers.screenId, screenId)));
    // The check holds the screen's lock from its first look at the computer.
    const looking = gate();
    const fetchHealth = computer.fetchHealth.bind(computer);
    vi.spyOn(computer, "fetchHealth").mockImplementationOnce(async () => {
      await looking.pass();
      return fetchHealth();
    });
    const reconciling = takeovers.reconcile();
    await looking.reached;

    const handingBack = handBack(NOTE);
    await waitingOrDone(handingBack);
    looking.open();
    await reconciling;
    await expect(handingBack).resolves.toEqual({ ok: true });

    expect(botd.state.owner).toBe(false);
    await seen(false);
    expect(await rows()).toMatchObject([{ status: "ended", endReason: "handed_back", note: NOTE }]);
  });
});
