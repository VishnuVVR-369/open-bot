// Test setup for the ChatGPT events suites: a stand-in for ChatGPT's webhook receiver that
// checks every signature on its own, a throwaway database with an owner who allowed ChatGPT, and
// a way to wait for what the feature tells your devices.
import { createHmac, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import http, { type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import {
  oauthProviderClient,
  oauthProviderConsent,
  teammates,
  user,
  type NotificationKind,
} from "@open-bot/db";
import { testDatabase } from "@open-bot/db/testing";
import { vi } from "vitest";
import type { Context, NotificationEvent } from "../context";
import { createNotification } from "../features/notifications";
import {
  ChatgptEvents,
  type ChatgptEventsOptions,
  type SubscribeInput,
} from "../features/chatgpt-events";

export const OWNER = "owner";
export const CLIENT = "https://chatgpt.com/oauth/client.json";
export const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
/** ChatGPT's callback for one subscription, as it really sends them. */
export const callback = (id = "abc") =>
  `https://connectors.api.openai.com/webhook/mcp-events/${id}`;

export interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
  json: Record<string, unknown> & { type?: string; challenge?: string; data?: unknown };
  /** The Standard Webhooks signature checks out under `SECRET`, with a fresh timestamp. */
  verified: boolean;
}

type Answer = { status: number; body?: string; headers?: Record<string, string> };
type Answering = (request: Received) => Answer | undefined | Promise<Answer | undefined>;

/**
 * Checks a Standard Webhooks signature the way a receiver does, independent of the worker's: any
 * one of the header's space-separated signatures may verify under `secret`.
 */
export function verifySignature(
  headers: IncomingHttpHeaders,
  body: string,
  secret: string,
): boolean {
  const id = String(headers["webhook-id"] ?? "");
  const timestamp = Number(headers["webhook-timestamp"]);
  if (!id || !Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300)
    return false;
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  return String(headers["webhook-signature"] ?? "")
    .split(" ")
    .some((signature) => {
      const [version, mac] = signature.split(",");
      const given = Buffer.from(mac ?? "", "base64");
      return (
        version === "v1" && given.length === expected.length && timingSafeEqual(given, expected)
      );
    });
}

/**
 * ChatGPT's webhook receiver: answers challenges by echoing them and takes every event, unless
 * `answer` says otherwise for a request.
 */
export function webhookReceiver() {
  const received: Received[] = [];
  const arrivals = new EventEmitter();
  let answer: Answering = () => undefined;
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const entry: Received = {
        path: request.url ?? "",
        headers: request.headers,
        body,
        json: JSON.parse(body),
        verified: verifySignature(request.headers, body, SECRET),
      };
      received.push(entry);
      arrivals.emit("request", entry);
      const chosen = (await answer(entry)) ?? {
        status: 200,
        body:
          entry.json.type === "verification"
            ? JSON.stringify({ challenge: entry.json.challenge })
            : "{}",
      };
      response
        .writeHead(chosen.status, { "content-type": "application/json", ...chosen.headers })
        .end(chosen.body ?? "");
    });
  });
  return {
    received,
    /** Events only, not challenges or control messages. */
    events: () => received.filter((entry) => entry.json.type === undefined),
    /** How to answer each request from now on; a promise holds the answer until it settles. */
    answerWith(next: Answering) {
      answer = next;
    },
    reset() {
      received.length = 0;
      answer = () => undefined;
    },
    /** Resolves with the first request, past or future, that matches. */
    next(match: (request: Received) => boolean): Promise<Received> {
      const seen = received.find(match);
      if (seen) return Promise.resolve(seen);
      return new Promise((resolve) => {
        const listen = (entry: Received) => {
          if (!match(entry)) return;
          arrivals.off("request", listen);
          resolve(entry);
        };
        arrivals.on("request", listen);
      });
    },
    async listen(): Promise<string> {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** A database with the owner, ChatGPT's consent and two teammates; services built on it. */
export function eventsHarness(url: string | undefined) {
  const database = testDatabase(url);
  const { db, pool } = database;
  const events = new EventEmitter();
  const receiver = webhookReceiver();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const env = {
    APP_URL: "https://openbot.example",
    ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
    CHATGPT_WEBHOOK_BASE_URL: "",
  };
  const ctx = { db, pool, events, env, log } as unknown as Context;
  const team = { ada: "", rex: "" };
  const started: ChatgptEvents[] = [];
  /** What the feature told your phones and browsers, in order. */
  const devices: NotificationEvent[] = [];
  events.on("notifyDevices", (event: NotificationEvent) => devices.push(event));

  return {
    db,
    pool,
    ctx,
    log,
    team,
    receiver,
    devices,
    async setup() {
      await database.create();
      env.CHATGPT_WEBHOOK_BASE_URL = await receiver.listen();
    },
    /** A fresh owner, consent and team, and nothing else. */
    async reset() {
      for (const service of started.splice(0)) await service.stop();
      await pool.query(
        'truncate chatgpt_event_subscriptions, chatgpt_event_deliveries, notifications, teammates, oauth_provider_client, "user" cascade',
      );
      await db.insert(user).values({ id: OWNER, name: "Owner", email: "owner@example.test" });
      await db
        .insert(oauthProviderClient)
        .values({ id: CLIENT, clientId: CLIENT, redirectUris: ["https://chatgpt.com/cb"] });
      await db
        .insert(oauthProviderConsent)
        .values({ id: "consent", clientId: CLIENT, userId: OWNER, scopes: ["openbot"] });
      const rows = await db
        .insert(teammates)
        .values([
          { name: "Ada", slug: "ada", role: "career", color: "#4f46e5" },
          { name: "Rex", slug: "rex", role: "travel", color: "#0f766e" },
        ])
        .returning({ id: teammates.id, name: teammates.name });
      team.ada = rows.find((row) => row.name === "Ada")!.id;
      team.rex = rows.find((row) => row.name === "Rex")!.id;
      receiver.reset();
      devices.length = 0;
      log.info.mockClear();
      log.warn.mockClear();
    },
    async teardown() {
      for (const service of started.splice(0)) await service.stop();
      await receiver.close();
      await database.drop();
    },
    /** A started service; `reset` and `teardown` stop it. */
    async service(options: ChatgptEventsOptions = {}) {
      const service = new ChatgptEvents(ctx, {
        retryDelaysMs: [20, 20],
        ...options,
        webhook: { timeoutMs: 2_000, ...options.webhook },
      });
      started.push(service);
      await service.start();
      return service;
    },
    /** Tell the owner something, as open-bot does: saved, then routed. */
    notify(
      kind: NotificationKind,
      input: { title: string; body?: string; teammateId?: string | null } & Record<string, unknown>,
    ) {
      return createNotification(ctx, { kind, ...input });
    },
    /** Resolves when the feature tells your devices about a notification with this title. */
    deviceAlert(title: string): Promise<NotificationEvent> {
      const seen = devices.find((event) => event.title === title);
      if (seen) return Promise.resolve(seen);
      return new Promise((resolve) => {
        const listen = (event: NotificationEvent) => {
          if (event.title !== title) return;
          events.off("notifyDevices", listen);
          resolve(event);
        };
        events.on("notifyDevices", listen);
      });
    },
  };
}

/** `events/subscribe` as ChatGPT sends it: no ttl, no cursor, the same secret every time. */
export function subscription(overrides: Partial<SubscribeInput> = {}): SubscribeInput {
  return {
    clientId: CLIENT,
    userId: OWNER,
    name: "run_finished",
    arguments: {},
    delivery: { mode: "webhook", url: callback(), secret: SECRET },
    cursor: null,
    ...overrides,
  };
}
