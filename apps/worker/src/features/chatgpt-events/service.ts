import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chatgptEventDeliveries as deliveries,
  chatgptEventSubscriptions as subscriptions,
  teammates,
} from "@open-bot/db";
import {
  callbackUrlProblem,
  canonicalJson,
  CHATGPT_EVENT_NAMES,
  decodeCursor,
  webhookSecretBytes,
  type ChatgptEventName,
  type EventCursor,
} from "@open-bot/domain";
import { decryptSecret, encryptSecret } from "@open-bot/domain/server";
import type { SubscribeResult } from "@open-bot/api/worker";
import { and, asc, count, eq, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { Context, NotificationEvent } from "../../context";
import { errorMessage } from "../../logger";
import { notificationEvent } from "../notifications";
import { DeliveryQueue, RETRY_DELAYS_MS } from "./deliveries";
import { consented, eventData, notificationsAfter, watermark } from "./stream";
import { postWebhook, type WebhookOptions } from "./webhook";

/** MCP Events' error codes (SEP-3415), sent back to ChatGPT as JSON-RPC errors. */
export const EVENT_ERRORS = {
  invalidParams: -32602,
  notFound: -32023,
  forbidden: -32024,
  resourceExhausted: -32025,
  unsupported: -32026,
  callbackEndpoint: -32027,
} as const;

export type Outcome<T> =
  { result: T } | { error: { code: number; message: string; data?: Record<string, unknown> } };

const fail = (code: number, message: string, data?: Record<string, unknown>) => ({
  error: { code, message, ...(data ? { data } : {}) },
});

/** A day, when ChatGPT suggests no lifetime: it refreshes about 7 minutes before the end. */
const DEFAULT_TTL_MS = 24 * 3600_000;
const MIN_TTL_MS = 60_000;
/** The furthest back a replay goes, and how many events it sends at most. */
const REPLAY_WINDOW_MS = 24 * 3600_000;
const REPLAY_LIMIT = 20;
const SUBSCRIPTIONS_PER_PRINCIPAL = 50;
/** The longest the worker sleeps between looks at its subscriptions. */
const MAX_SLEEP_MS = 3600_000;

const argumentsSchema = z
  .object({ teammates: z.array(z.string().min(1).max(200)).min(1).max(50).optional() })
  .strict();

export interface SubscribeInput {
  clientId: string;
  userId: string;
  name: string;
  arguments: Record<string, unknown>;
  delivery: { mode?: string; url: string; secret: string };
  cursor: string | null;
  ttlMs?: number | null;
  maxAgeMs?: number;
}

export interface SubscriptionKey {
  clientId: string;
  userId: string;
  name: string;
  arguments: Record<string, unknown>;
  delivery: { url: string };
}

export interface ChatgptEventsOptions {
  retryDelaysMs?: readonly number[];
  webhook?: Partial<WebhookOptions>;
}

/** The subscription's id: derived from its key, so the same key always finds the same row. */
export function subscriptionId(key: SubscriptionKey): string {
  const digest = createHash("sha256")
    .update(
      canonicalJson([key.clientId, key.userId, key.delivery.url, key.name, key.arguments ?? {}]),
    )
    .digest("hex");
  return `sub_${digest.slice(0, 32)}`;
}

/**
 * ChatGPT's subscriptions to open-bot's events (MCP Events, webhook delivery): subscribing with
 * a verified callback, refreshing, unsubscribing, ending them when access is revoked or they
 * lapse, and routing each notification to ChatGPT or, when it isn't listening or can't be
 * reached, to your phone and browsers. Only this feature writes its two tables.
 */
export class ChatgptEvents {
  readonly queue: DeliveryQueue;
  private readonly webhook: WebhookOptions;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;

  constructor(
    private readonly ctx: Pick<Context, "db" | "env" | "log" | "events">,
    options: ChatgptEventsOptions = {},
  ) {
    this.webhook = {
      timeoutMs: 10_000,
      standInBase: ctx.env.CHATGPT_WEBHOOK_BASE_URL,
      ...options.webhook,
    };
    this.queue = new DeliveryQueue(
      ctx,
      { retryDelaysMs: options.retryDelaysMs ?? RETRY_DELAYS_MS, webhook: this.webhook },
      () => void this.schedule(),
    );
  }

  private readonly onNotification = (event: NotificationEvent) => void this.queue.route(event);

  async start(): Promise<void> {
    this.stopped = false;
    this.ctx.events.on("notification", this.onNotification);
    // Deliveries a restart interrupted, and subscriptions that lapsed while it was down.
    await this.wake();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.ctx.events.off("notification", this.onNotification);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.queue.drain().catch(() => {});
  }

  private async wake(): Promise<void> {
    try {
      await this.sweep();
    } catch (error) {
      this.ctx.log.warn("sweeping ChatGPT event subscriptions failed", {
        error: errorMessage(error),
      });
    }
    this.queue.kick();
  }

  /** Sleep until the next delivery is due or the next subscription lapses. */
  private async schedule(): Promise<void> {
    if (this.stopped) return;
    let next = Date.now() + MAX_SLEEP_MS;
    try {
      const due = await this.queue.nextDue();
      const [lapse] = await this.ctx.db
        .select({ at: sql<Date | null>`min(${subscriptions.refreshBefore})` })
        .from(subscriptions);
      for (const at of [due, lapse?.at ? new Date(lapse.at) : null])
        if (at) next = Math.min(next, at.getTime());
    } catch (error) {
      this.ctx.log.warn("could not plan ChatGPT event deliveries", { error: errorMessage(error) });
      next = Date.now() + 30_000;
    }
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.wake(), Math.max(0, next - Date.now()));
  }

  /** `events/subscribe`: create a subscription once its callback answers the challenge, or refresh one. */
  async subscribe(input: SubscribeInput): Promise<Outcome<SubscribeResult>> {
    if (!(CHATGPT_EVENT_NAMES as readonly string[]).includes(input.name))
      return fail(EVENT_ERRORS.notFound, `open-bot has no event called ${input.name}.`, {
        kind: "event",
      });
    const name = input.name as ChatgptEventName;
    if (input.delivery.mode !== undefined && input.delivery.mode !== "webhook")
      return fail(EVENT_ERRORS.unsupported, "open-bot delivers events by webhook only.", {
        feature: "deliveryMode",
        value: input.delivery.mode,
      });
    const args = argumentsSchema.safeParse(input.arguments ?? {});
    if (!args.success)
      return fail(EVENT_ERRORS.invalidParams, "The arguments don't match the event's inputSchema.");
    if (!webhookSecretBytes(input.delivery.secret))
      return fail(
        EVENT_ERRORS.invalidParams,
        "delivery.secret must be whsec_ and the base64 of 24 to 64 bytes.",
      );
    const urlProblem = callbackUrlProblem(input.delivery.url);
    if (urlProblem) return fail(EVENT_ERRORS.invalidParams, urlProblem);
    let cursor: EventCursor | null = null;
    if (input.cursor !== null) {
      cursor = decodeCursor(input.cursor);
      if (!cursor) return fail(EVENT_ERRORS.invalidParams, "Invalid cursor.");
    }
    const teammateIds = await this.resolveTeammates(args.data.teammates);
    if ("missing" in teammateIds)
      return fail(EVENT_ERRORS.invalidParams, `No teammate is called "${teammateIds.missing}".`);

    const id = subscriptionId(input);
    let [existing] = await this.ctx.db.select().from(subscriptions).where(eq(subscriptions.id, id));
    if (existing && existing.refreshBefore <= new Date()) {
      await this.remove([existing.id], "lapsed before its refresh");
      existing = undefined;
    }
    if (!existing) {
      const [{ value: held } = { value: 0 }] = await this.ctx.db
        .select({ value: count() })
        .from(subscriptions)
        .where(
          and(eq(subscriptions.clientId, input.clientId), eq(subscriptions.userId, input.userId)),
        );
      if (held >= SUBSCRIPTIONS_PER_PRINCIPAL)
        return fail(EVENT_ERRORS.resourceExhausted, "Too many event subscriptions.", {
          limit: "subscriptions",
          max: SUBSCRIPTIONS_PER_PRINCIPAL,
        });
      if (!(await this.verifiedBefore(input))) {
        const reason = await this.challenge(id, input.delivery);
        if (reason)
          return fail(EVENT_ERRORS.callbackEndpoint, "The callback didn't pass verification.", {
            reason,
          });
      }
    }

    const ttl =
      typeof input.ttlMs === "number"
        ? Math.min(Math.max(input.ttlMs, MIN_TTL_MS), DEFAULT_TTL_MS)
        : DEFAULT_TTL_MS;
    const refreshBefore = new Date(Date.now() + ttl);
    const secretEncrypted = encryptSecret(input.delivery.secret, this.ctx.env.ENCRYPTION_KEY);
    await this.ctx.db
      .insert(subscriptions)
      .values({
        id,
        clientId: input.clientId,
        userId: input.userId,
        event: name,
        arguments: input.arguments ?? {},
        teammateIds: teammateIds.ids,
        callbackUrl: input.delivery.url,
        secretEncrypted,
        refreshBefore,
      })
      .onConflictDoUpdate({
        target: subscriptions.id,
        set: {
          secretEncrypted,
          refreshBefore,
          teammateIds: teammateIds.ids,
          refreshedAt: new Date(),
        },
      });
    if (existing)
      this.ctx.log.info("ChatGPT refreshed an event subscription", { subscription: id, name });
    else this.ctx.log.info("ChatGPT subscribed to an event", { subscription: id, name });

    const truncated =
      !existing && cursor
        ? await this.replay(id, name, teammateIds.ids, cursor, input.maxAgeMs)
        : false;
    void this.schedule();
    return {
      result: {
        id,
        refreshBefore: refreshBefore.toISOString(),
        cursor: await watermark(this.ctx.db, id),
        truncated,
        ...(existing
          ? {
              deliveryStatus: {
                active: true,
                lastDeliveryAt: existing.lastDeliveryAt?.toISOString() ?? null,
                lastError: existing.lastError ?? null,
                ...(existing.failedSince
                  ? { failedSince: existing.failedSince.toISOString() }
                  : {}),
              },
            }
          : {}),
      },
    };
  }

  /** `events/unsubscribe`: end the subscription with this key now. */
  async unsubscribe(key: SubscriptionKey): Promise<Outcome<Record<string, never>>> {
    const removed = await this.remove([subscriptionId(key)], "unsubscribed");
    if (!removed)
      return fail(EVENT_ERRORS.notFound, "No such subscription.", { kind: "subscription" });
    return { result: {} };
  }

  /**
   * End the subscriptions whose ChatGPT client lost the owner's consent (Disconnect), telling
   * each callback so; their pending events go to your devices.
   */
  async prune(): Promise<number> {
    const revoked = await this.ctx.db
      .select()
      .from(subscriptions)
      .where(sql`not ${consented}`);
    if (!revoked.length) return 0;
    await this.remove(
      revoked.map((row) => row.id),
      "access revoked",
    );
    // Best effort, after they are gone: MCP Events' `terminated` envelope.
    const body = JSON.stringify({
      type: "terminated",
      error: {
        code: EVENT_ERRORS.forbidden,
        message: "Forbidden",
        data: { reason: "Access revoked" },
      },
    });
    await Promise.all(
      revoked.map((row) =>
        postWebhook(
          {
            url: row.callbackUrl,
            secret: decryptSecret(row.secretEncrypted, this.ctx.env.ENCRYPTION_KEY),
            subscriptionId: row.id,
            messageId: `msg_terminated_${randomBytes(12).toString("hex")}`,
            body,
          },
          this.webhook,
        ),
      ),
    );
    return revoked.length;
  }

  /** End lapsed subscriptions, and those that lost consent; forget old deliveries. */
  async sweep(): Promise<void> {
    const lapsed = await this.ctx.db
      .select()
      .from(subscriptions)
      .where(lte(subscriptions.refreshBefore, new Date()));
    for (const row of lapsed)
      this.ctx.log.warn("a ChatGPT event subscription lapsed without a refresh", {
        subscription: row.id,
        event: row.event,
        refreshBefore: row.refreshBefore.toISOString(),
      });
    await this.remove(
      lapsed.map((row) => row.id),
      "lapsed",
    );
    await this.prune();
    await this.queue.sweep();
  }

  /**
   * Remove subscriptions and their pending deliveries; events only they were carrying go to your
   * phone and browsers instead. Returns how many were removed.
   */
  private async remove(ids: string[], why: string): Promise<number> {
    if (!ids.length) return 0;
    const { removed, orphans } = await this.ctx.db.transaction(async (tx) => {
      // Locked first, in the order deliveries lock them (`DeliveryQueue.finish`): a removal or a
      // delivery finishing at the same time waits, then sees what this one did, so each event
      // reaches your devices once, and never zero times.
      const held = await tx
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .where(inArray(subscriptions.id, ids))
        .orderBy(asc(subscriptions.id))
        .for("update");
      if (!held.length) return { removed: 0, orphans: [] };
      const heldIds = held.map((row) => row.id);
      const orphans = await this.queue.orphaned(tx, heldIds);
      const removed = await tx
        .delete(subscriptions)
        .where(inArray(subscriptions.id, heldIds))
        .returning({ id: subscriptions.id });
      return { removed: removed.length, orphans };
    });
    if (removed) this.ctx.log.info("ended ChatGPT event subscriptions", { count: removed, why });
    for (const event of orphans) this.ctx.events.emit("notifyDevices", event);
    return removed;
  }

  /** The teammates the arguments name, by id or name; null for all. */
  private async resolveTeammates(
    names: string[] | undefined,
  ): Promise<{ ids: string[] | null } | { missing: string }> {
    if (!names) return { ids: null };
    const team = await this.ctx.db
      .select({ id: teammates.id, name: teammates.name })
      .from(teammates);
    const ids = new Set<string>();
    for (const wanted of names) {
      const match = team.find(
        (teammate) =>
          teammate.id === wanted || teammate.name.toLowerCase() === wanted.trim().toLowerCase(),
      );
      if (!match) return { missing: wanted };
      ids.add(match.id);
    }
    return { ids: [...ids].sort() };
  }

  /** Whether this ChatGPT client already proved this callback is its own (a live subscription to it). */
  private async verifiedBefore(input: SubscribeInput): Promise<boolean> {
    const [row] = await this.ctx.db
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.clientId, input.clientId),
          eq(subscriptions.userId, input.userId),
          eq(subscriptions.callbackUrl, input.delivery.url),
          sql`${subscriptions.refreshBefore} > now()`,
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  /**
   * POSTs a signed single-use challenge to the callback; it must echo it in a 2xx answer. Returns
   * why it failed, as MCP Events names it, or null when it passed.
   */
  private async challenge(
    id: string,
    delivery: { url: string; secret: string },
  ): Promise<string | null> {
    const challenge = randomBytes(24).toString("base64url");
    const answer = await postWebhook(
      {
        url: delivery.url,
        secret: delivery.secret,
        subscriptionId: id,
        messageId: `msg_verification_${randomBytes(12).toString("hex")}`,
        body: JSON.stringify({ type: "verification", challenge }),
      },
      this.webhook,
    );
    if (!answer.ok) {
      this.ctx.log.warn("a ChatGPT callback failed verification", {
        subscription: id,
        status: answer.status,
        reason: answer.error,
      });
      return answer.error;
    }
    let echoed = "";
    try {
      const parsed = JSON.parse(answer.body) as { challenge?: unknown };
      if (typeof parsed.challenge === "string") echoed = parsed.challenge;
    } catch {
      // Not JSON: no echo.
    }
    const ok =
      echoed.length === challenge.length &&
      timingSafeEqual(Buffer.from(echoed), Buffer.from(challenge));
    if (!ok) {
      this.ctx.log.warn("a ChatGPT callback didn't echo the challenge", { subscription: id });
      return "challenge_failed";
    }
    return null;
  }

  /**
   * Queue the events after `cursor` for a new subscription, at most a day back (or `maxAgeMs`)
   * and 20 events. Your devices had them already. Returns whether some were skipped.
   */
  private async replay(
    id: string,
    name: ChatgptEventName,
    teammateIds: string[] | null,
    cursor: EventCursor,
    maxAgeMs: number | undefined,
  ): Promise<boolean> {
    const since = new Date(Date.now() - Math.min(maxAgeMs ?? REPLAY_WINDOW_MS, REPLAY_WINDOW_MS));
    const query = { event: name, teammateIds, cursor };
    const recent = await notificationsAfter(this.ctx.db, {
      ...query,
      since,
      limit: REPLAY_LIMIT + 1,
    });
    const older = await notificationsAfter(this.ctx.db, {
      ...query,
      since: new Date(0),
      until: since,
      limit: 1,
    });
    // The newest ones, sent oldest first.
    const sent = recent.slice(0, REPLAY_LIMIT).reverse();
    if (sent.length) {
      const values = await Promise.all(
        sent.map(async (row) => ({
          subscriptionId: id,
          notificationId: row.id,
          data: await eventData(this.ctx.db, this.ctx.env.APP_URL, notificationEvent(row)),
          fallback: false,
        })),
      );
      await this.ctx.db.insert(deliveries).values(values);
      this.queue.kick();
    }
    return recent.length > REPLAY_LIMIT || older.length > 0;
  }
}
