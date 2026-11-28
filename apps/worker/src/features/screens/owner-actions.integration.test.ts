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
  };
  const lease = (): LeaseHolder => (state.owner ? OWNER : null);
  const connected = new Set<WebSocket>();
  const broadcast = (event: unknown) => {
    for (const ws of connected) ws.send(JSON.stringify(event));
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
        ? async () => health()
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
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, state };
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
      screenId,
      botd,
      computer,
      takeovers,
      take: () => call(routes.screens.take, { screenId }, context),
      handBack: (note: string | null) =>
        call(routes.screens.handBack, { screenId, note, clearCode: false }, context),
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
