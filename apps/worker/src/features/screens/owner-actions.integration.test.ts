import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { botdContract } from "@open-bot/api/botd";
import { screenTakeovers, teammates } from "@open-bot/db";
import { testDatabase, testDatabaseServer } from "@open-bot/db/testing";
import type { LeaseHolder } from "@open-bot/domain";
import { call } from "@orpc/server";
import { and, eq, ne, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { ComputerClient } from "../../computer/client";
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

async function computerStandIn(screenId: string) {
  const state = {
    owner: false,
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
  const broadcast = (event: unknown) => {
    if (state.holdEvents) held.push(JSON.stringify(event));
    else for (const ws of connected) ws.send(JSON.stringify(event));
  };
  const sendHeldEvents = () => {
    state.holdEvents = false;
    for (const event of held.splice(0)) for (const ws of connected) ws.send(event);
  };
  const health = () => ({
    ok: true,
    bootedAt: since,
    agent: "running",
    screens: [{ id: screenId, state: "running", browser: "running", lease: lease() }],
    egress: { mode: "off", agentOnline: false, tunnelConnected: false },
  });
  const routes: Record<string, () => Promise<unknown>> = {
    [pathOf(botdContract.leases.take)]: async () => {
      const previous = lease();
      state.owner = true;
      broadcast({ type: "lease", screenId, holder: lease(), reason: "preempted" });
      await state.beforeAnswer.take?.();
      return { previous, holder: lease() };
    },
    [pathOf(botdContract.leases.release)]: async () => {
      const released = state.owner;
      state.owner = false;
      if (released) broadcast({ type: "lease", screenId, holder: null, reason: "handed_back" });
      await state.beforeAnswer.release?.();
      return { released };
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
    const body = handler ? await handler() : { error: "not found", code: "NOT_FOUND" };
    response.writeHead(handler ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) =>
    sockets.handleUpgrade(request, socket, head, (ws) => {
      connected.add(ws);
      ws.send(JSON.stringify({ type: "lease", screenId, holder: lease() }));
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
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    state,
    sendHeldEvents,
  };
}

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

  async function setUp() {
    const [teammate] = await db
      .insert(teammates)
      .values({ name: "Rex", slug: `rex-${randomUUID()}`, role: "Test", color: "#123456" })
      .returning();
    const screenId = teammate!.id;
    const botd = await computerStandIn(screenId);
    const computer = new ComputerClient(botd.url, "secret", logger());
    cleanup.push(() => computer.stop());
    const ctx = {
      db,
      pool,
      computer,
      events: new EventEmitter(),
      log: logger(),
    } as unknown as Context;
    const takeovers = new TakeoverService(ctx, new SessionRegistry());
    const routes = screenRoutes(
      ctx,
      { findTeammate: async (id) => ({ id }) },
      takeovers,
      new ScreenOperationService(ctx, takeovers),
    );
    computer.start();
    await vi.waitFor(() => expect(computer.online).toBe(true), SETTLED);
    const context = { context: { path: "/internal/screens" } };
    return {
      ctx,
      screenId,
      botd,
      computer,
      takeovers,
      take: () => call(routes.screens.take, { screenId }, context),
      handBack: (note: string | null) =>
        call(routes.screens.handBack, { screenId, note, clearCode: false }, context),
      dismiss: (takeoverId: string) => call(routes.takeovers.dismiss, { takeoverId }, context),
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
  async function waitingOrDone(action: Promise<unknown>) {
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
      expect(rows[0]!.waiting).toBeGreaterThan(0);
    }, SETTLED);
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

  it("keeps the takeover you just started when your hand-back's release event arrives late", async () => {
    const { ctx, screenId, botd, take, handBack, rows, seen } = await setUp();
    await take();
    await seen(true);

    // botd tells the worker it let go only after it answered the hand-back and the take-over queued
    // behind it, as when its event socket is slower than the calls.
    botd.state.holdEvents = true;
    await handBack(NOTE);
    await take();
    expect(await rows()).toMatchObject([
      { status: "ended", endReason: "handed_back", note: NOTE },
      { status: "active" },
    ]);
    const asked = botd.state.healthRequests;
    // The late "you let go" event, then the take-over's "you hold it" event.
    botd.sendHeldEvents();

    // The worker either asks botd who holds the screen before it ends anything, or ends it at once.
    await vi.waitFor(async () => {
      if (botd.state.healthRequests > asked) return;
      expect((await rows())[1]).toMatchObject({ status: "ended" });
    }, SETTLED);
    await seen(true);
    // It asked while holding the screen's lock: once you can take that lock, it has decided.
    await withOwnerScreenLock(ctx, screenId, async () => {});

    expect(botd.state.owner).toBe(true);
    expect(await rows()).toMatchObject([
      { status: "ended", endReason: "handed_back", note: NOTE },
      { status: "active" },
    ]);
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
