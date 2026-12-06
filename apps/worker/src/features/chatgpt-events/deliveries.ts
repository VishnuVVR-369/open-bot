// Sending events to ChatGPT: one signed POST per event and subscription, retried with backoff
// from the table (so a restart resumes them), and your phone and browsers told instead when an
// event can't reach ChatGPT.
import {
  chatgptEventDeliveries as deliveries,
  chatgptEventSubscriptions as subscriptions,
  notifications,
} from "@open-bot/db";
import { chatgptEventFor, type ChatgptDeliveryError } from "@open-bot/domain";
import { decryptSecret } from "@open-bot/domain/server";
import { and, asc, eq, inArray, lte, ne, sql } from "drizzle-orm";
import type { Context, NotificationEvent } from "../../context";
import { errorMessage } from "../../logger";
import { notificationEvent } from "../notifications";
import { consented, eventData, hears, watermark } from "./stream";
import { MAX_BODY_BYTES, postWebhook, type WebhookOptions } from "./webhook";

export interface DeliveryOptions {
  /** Waits after each failed attempt; one attempt more than there are waits. */
  retryDelaysMs: readonly number[];
  webhook: WebhookOptions;
}

/** Five attempts over about nine minutes, as MCP Events suggests (3 to 5 within 10 to 15). */
export const RETRY_DELAYS_MS = [10_000, 60_000, 180_000, 300_000] as const;

type Due = {
  id: string;
  attempts: number;
  fallback: boolean;
  notificationId: string;
  data: typeof deliveries.$inferSelect.data;
  subscriptionId: string;
  event: string;
  callbackUrl: string;
  secretEncrypted: string;
  previousSecretEncrypted: string | null;
  previousSecretUntil: Date | null;
  createdAt: Date;
};

/**
 * The secrets a message to this subscription is signed with: its own, and the one it replaced
 * while the rotation's grace window lasts, so the receiver verifies it under either.
 */
export function signingSecrets(
  row: Pick<Due, "secretEncrypted" | "previousSecretEncrypted" | "previousSecretUntil">,
  key: string,
): string[] {
  const secrets = [decryptSecret(row.secretEncrypted, key)];
  if (
    row.previousSecretEncrypted &&
    row.previousSecretUntil &&
    row.previousSecretUntil > new Date()
  )
    secrets.push(decryptSecret(row.previousSecretEncrypted, key));
  return secrets;
}

export class DeliveryQueue {
  private draining: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  /** The attempt being sent now, and its subscription. */
  private inFlight: { subscriptionId: string; done: Promise<void> } | null = null;

  constructor(
    private readonly ctx: Pick<Context, "db" | "env" | "log" | "events">,
    private readonly options: DeliveryOptions,
    /** Called when a drain finishes, to set the next wake-up. */
    private readonly settled: () => void,
  ) {}

  /**
   * A notification was made: queue it for every live subscription that hears about it, or tell
   * your phone and browsers when none does. Any failure here tells them too.
   */
  async route(event: NotificationEvent): Promise<void> {
    let queued = 0;
    try {
      queued = await this.queue(event);
    } catch (error) {
      this.ctx.log.warn("could not queue a ChatGPT event; telling your devices", {
        error: errorMessage(error),
      });
    }
    if (queued === 0) this.ctx.events.emit("notifyDevices", event);
    else this.kick();
  }

  private async queue(event: NotificationEvent): Promise<number> {
    const name = chatgptEventFor(event.kind);
    if (!name) return 0;
    const live = await this.ctx.db
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.event, name),
          sql`${subscriptions.refreshBefore} > now()`,
          hears(event.teammateId),
          consented,
        ),
      );
    if (!live.length) return 0;
    const data = await eventData(this.ctx.db, this.ctx.env.APP_URL, event);
    // A replay for a subscription made just now may have queued it already, as one your devices
    // had: they haven't, so it falls back to them like any other.
    await this.ctx.db
      .insert(deliveries)
      .values(
        live.map((subscription) => ({
          subscriptionId: subscription.id,
          notificationId: event.id,
          data,
          fallback: true,
        })),
      )
      .onConflictDoUpdate({
        target: [deliveries.subscriptionId, deliveries.notificationId],
        set: { fallback: true },
      });
    return live.length;
  }

  /** Send what is due now, in the background. */
  kick(): void {
    if (this.stopped) return;
    void this.drain().catch((error: unknown) =>
      this.ctx.log.warn("ChatGPT event delivery deferred", { error: errorMessage(error) }),
    );
  }

  /** Send everything due, one at a time; resolves when nothing due is left. */
  drain(): Promise<void> {
    if (this.stopped) return this.draining ?? Promise.resolve();
    if (this.draining) {
      this.again = true;
      return this.draining;
    }
    this.draining = (async () => {
      try {
        do {
          this.again = false;
          while (!this.stopped && (await this.sendDue()) > 0);
        } while (this.again && !this.stopped);
      } finally {
        this.draining = null;
        this.settled();
      }
    })();
    return this.draining;
  }

  /**
   * Send nothing more: resolves once the attempt in flight, if any, has finished. One cut off
   * by the process ending is retried after its lease, so stopping never loses an event.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.draining?.catch(() => {});
  }

  /** Resolves once an attempt in flight to one of these subscriptions has finished. */
  async settle(subscriptionIds: readonly string[]): Promise<void> {
    const current = this.inFlight;
    if (!current || !subscriptionIds.includes(current.subscriptionId)) return;
    this.ctx.log.info("waiting for a ChatGPT event delivery in flight", {
      subscription: current.subscriptionId,
    });
    await current.done.catch(() => {});
  }

  /** When the next pending delivery is due, if any. */
  async nextDue(): Promise<Date | null> {
    const [row] = await this.ctx.db
      .select({ at: sql<Date | null>`min(${deliveries.nextAttemptAt})` })
      .from(deliveries)
      .where(eq(deliveries.status, "pending"));
    return row?.at ? new Date(row.at) : null;
  }

  private async sendDue(): Promise<number> {
    const due: Due[] = await this.ctx.db
      .select({
        id: deliveries.id,
        attempts: deliveries.attempts,
        fallback: deliveries.fallback,
        notificationId: deliveries.notificationId,
        data: deliveries.data,
        subscriptionId: subscriptions.id,
        event: subscriptions.event,
        callbackUrl: subscriptions.callbackUrl,
        secretEncrypted: subscriptions.secretEncrypted,
        previousSecretEncrypted: subscriptions.previousSecretEncrypted,
        previousSecretUntil: subscriptions.previousSecretUntil,
        createdAt: notifications.createdAt,
      })
      .from(deliveries)
      .innerJoin(subscriptions, eq(subscriptions.id, deliveries.subscriptionId))
      .innerJoin(notifications, eq(notifications.id, deliveries.notificationId))
      .where(
        and(
          eq(deliveries.status, "pending"),
          lte(deliveries.nextAttemptAt, new Date()),
          // A subscription that lapsed or lost consent gets nothing more: its events wait for the
          // sweep that ends it, which gives them to your devices.
          sql`${subscriptions.refreshBefore} > now()`,
          consented,
        ),
      )
      .orderBy(asc(deliveries.nextAttemptAt))
      .limit(10);
    let sent = 0;
    for (const delivery of due) {
      if (this.stopped) break;
      const done = this.attempt(delivery);
      this.inFlight = { subscriptionId: delivery.subscriptionId, done };
      try {
        await done;
      } finally {
        this.inFlight = null;
      }
      sent++;
    }
    return sent;
  }

  private async attempt(delivery: Due): Promise<void> {
    // Held while it is sent: a crash mid-send retries it after this, not never.
    await this.ctx.db
      .update(deliveries)
      .set({
        nextAttemptAt: new Date(Date.now() + this.options.webhook.timeoutMs + 30_000),
      })
      .where(eq(deliveries.id, delivery.id));
    const body = JSON.stringify({
      eventId: delivery.notificationId,
      name: delivery.event,
      timestamp: delivery.createdAt.toISOString(),
      data: delivery.data,
      // Where the stream stands once this event is in: a resubscribe from it won't replay it.
      cursor: await watermark(this.ctx.db, delivery.subscriptionId, delivery.id),
    });
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      this.ctx.log.warn("a ChatGPT event was too big to send", { delivery: delivery.id });
      return this.finish(delivery, "http_4xx");
    }
    const answer = await postWebhook(
      {
        url: delivery.callbackUrl,
        secrets: signingSecrets(delivery, this.ctx.env.ENCRYPTION_KEY),
        subscriptionId: delivery.subscriptionId,
        messageId: `msg_${delivery.id.replaceAll("-", "")}`,
        body,
      },
      this.options.webhook,
    );
    if (answer.ok) return this.finish(delivery, null);
    const attempts = delivery.attempts + 1;
    // 410: the receiver doesn't want this one; 413: it never will. Neither is retried.
    const final =
      answer.status === 410 ||
      answer.status === 413 ||
      attempts > this.options.retryDelaysMs.length;
    this.ctx.log.warn("a ChatGPT event delivery failed", {
      delivery: delivery.id,
      subscription: delivery.subscriptionId,
      status: answer.status,
      reason: answer.error,
      attempts,
      final,
    });
    if (final) return this.finish(delivery, answer.error);
    await this.ctx.db.transaction(async (tx) => {
      await tx
        .update(deliveries)
        .set({
          attempts,
          nextAttemptAt: new Date(Date.now() + this.options.retryDelaysMs[attempts - 1]!),
        })
        .where(eq(deliveries.id, delivery.id));
      await this.recordFailure(tx, delivery.subscriptionId, answer.error);
    });
  }

  private async recordFailure(
    tx: Pick<Context["db"], "update">,
    subscriptionId: string,
    error: ChatgptDeliveryError,
  ) {
    await tx
      .update(subscriptions)
      .set({ lastError: error, failedSince: sql`coalesce(${subscriptions.failedSince}, now())` })
      .where(eq(subscriptions.id, subscriptionId));
  }

  /** A delivery is done: sent (`error` null) or given up on, which may tell your devices. */
  private async finish(delivery: Due, error: ChatgptDeliveryError | null): Promise<void> {
    const devices = await this.ctx.db.transaction(async (tx) => {
      // Locked in the order a removal locks them (subscription, then notification), so this and
      // a removal of any subscription carrying the event never both leave it to the other.
      const [held] = await tx
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .where(eq(subscriptions.id, delivery.subscriptionId))
        .for("update");
      // Removed meanwhile: the removal gave its pending events to your devices.
      if (!held) return null;
      await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(eq(notifications.id, delivery.notificationId))
        .for("update");
      const [moved] = await tx
        .update(deliveries)
        .set({ status: error ? "failed" : "delivered", finishedAt: new Date() })
        .where(and(eq(deliveries.id, delivery.id), eq(deliveries.status, "pending")))
        .returning({ id: deliveries.id });
      if (!moved) return null;
      if (!error) {
        await tx
          .update(subscriptions)
          .set({ lastDeliveryAt: new Date(), lastError: null, failedSince: null })
          .where(eq(subscriptions.id, delivery.subscriptionId));
        return null;
      }
      await this.recordFailure(tx, delivery.subscriptionId, error);
      if (!delivery.fallback) return null;
      // Another subscription that got it, or may still, means ChatGPT heard or will hear.
      const [other] = await tx
        .select({ id: deliveries.id })
        .from(deliveries)
        .where(
          and(
            eq(deliveries.notificationId, delivery.notificationId),
            ne(deliveries.id, delivery.id),
            inArray(deliveries.status, ["pending", "delivered"]),
          ),
        )
        .limit(1);
      if (other) return null;
      const [row] = await tx
        .select()
        .from(notifications)
        .where(eq(notifications.id, delivery.notificationId));
      return row ? notificationEvent(row) : null;
    });
    if (devices) this.ctx.events.emit("notifyDevices", devices);
  }

  /**
   * Subscriptions about to be removed: the notifications still waiting for them that no other
   * subscription will deliver, to send to your devices instead. Read inside the removal's
   * transaction.
   */
  async orphaned(
    tx: Pick<Context["db"], "select" | "selectDistinct">,
    subscriptionIds: string[],
  ): Promise<NotificationEvent[]> {
    if (!subscriptionIds.length) return [];
    // Their notifications, locked in id order, as a delivery finishing locks its one.
    await tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        inArray(
          notifications.id,
          tx
            .select({ id: deliveries.notificationId })
            .from(deliveries)
            .where(
              and(
                inArray(deliveries.subscriptionId, subscriptionIds),
                eq(deliveries.status, "pending"),
              ),
            ),
        ),
      )
      .orderBy(asc(notifications.id))
      .for("update");
    const rows = await tx
      .selectDistinct({ notification: notifications })
      .from(deliveries)
      .innerJoin(notifications, eq(notifications.id, deliveries.notificationId))
      .where(
        and(
          inArray(deliveries.subscriptionId, subscriptionIds),
          eq(deliveries.status, "pending"),
          eq(deliveries.fallback, true),
          sql`not exists (select 1 from ${deliveries} other where other.notification_id = ${deliveries.notificationId} and other.status in ('pending', 'delivered') and other.subscription_id not in (${sql.join(
            subscriptionIds.map((id) => sql`${id}`),
            sql`, `,
          )}))`,
        ),
      );
    return rows.map((row) => notificationEvent(row.notification));
  }

  /** Forget deliveries finished more than a day ago. */
  async sweep(): Promise<void> {
    await this.ctx.db
      .delete(deliveries)
      .where(
        and(
          ne(deliveries.status, "pending"),
          lte(deliveries.finishedAt, new Date(Date.now() - 24 * 3600_000)),
        ),
      );
  }
}
