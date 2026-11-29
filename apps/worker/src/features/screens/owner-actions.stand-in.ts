import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { botdContract } from "@open-bot/api/botd";
import type { LeaseHolder, LeaseReleaseReason } from "@open-bot/domain";
import { WebSocketServer, type WebSocket } from "ws";

/* The stand-in computer for owner-actions.integration.test.ts. */

export const since = "2026-11-28T00:00:00.000Z";
export const OWNER = { kind: "user", since, lastInputAt: since } as const;

function pathOf(procedure: { "~orpc": { route: { path?: string } } }): string {
  return procedure["~orpc"].route.path!;
}

/**
 * `versions`: numbers its lease changes, as botd does since it sends `LeaseVersion`. Without them it
 * is a botd from before, still deployed while the worker deploys first.
 */
export async function computerStandIn(screenId: string, { versions = true } = {}) {
  let seq = 0;
  let boot = "boot-1";
  const version = () => (versions ? { version: { boot, seq } } : {});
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
  let marks = 0;
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const ws of connected) ws.terminate();
        server.close(() => resolve());
      }),
    state,
    sendHeldEvents,
    /** botd lets the screen go on its own: after you were idle or disconnected. */
    release: (reason: Exclude<LeaseReleaseReason, "handed_back">) => change(false, reason),
    /** botd starts again, so it numbers its changes from the start, under another `boot`. */
    restart: () => {
      boot = "boot-2";
      seq = 0;
    },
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
export const MARK_SCREEN = "0d5e8f90-1b2c-4d5e-8f90-123456789abc";
