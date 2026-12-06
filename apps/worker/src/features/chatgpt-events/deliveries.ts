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
import { and, asc, eq, exists, inArray, lte, ne, sql } from "drizzle-orm";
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

/** The database's time `ms` from now: every due and lapse time is the database's, never the worker's. */
const fromNow = (ms: number) => sql<Date>`now() + ${ms} * interval '1 millisecond'`;

/** The subscription hasn't lapsed, by the database's clock. */
const live = sql`${subscriptions.refreshBefore} > now()`;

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
  private inFlight: { subscriptionId: string; done: Promise<unknown> } | null = null;
  /**
   * Subscriptions being removed, with how many removals hold each: nothing more is sent to them,
   * even what the send loop already read, until the removal's transaction has committed.
   */
  private readonly ending = new Map<string, number>();
  /** A delivery was skipped for a removal that may yet fail: look again once it ends. */
  private skipped = false;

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
    return this.ctx.db.transaction(async (tx) => {
      // Held, in id order, before the insert's foreign keys take the notification: everything
      // that locks both takes subscriptions first, in id order, so none of them deadlock. One
      // being removed is waited for and then left out.
      const listening = await tx
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .where(and(eq(subscriptions.event, name), live, hears(event.teammateId), consented))
        .orderBy(asc(subscriptions.id))
        .for("key share");
      if (!listening.length) return 0;
      const data = await eventData(tx, this.ctx.env.APP_URL, event);
      // A replay for a subscription made just now may have queued it already, as one your
      // devices had: they haven't, so it falls back to them like any other.
      await tx
        .insert(deliveries)
        .values(
          listening.map((subscription) => ({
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
      return listening.length;
    });
  }

  /**
   * Queue events a new subscription missed, which your devices had already; one queued live
   * meanwhile stays as it is. Nothing when the subscription is gone.
   */
  async replay(
    subscriptionId: string,
    values: { notificationId: string; data: typeof deliveries.$inferInsert.data }[],
  ): Promise<void> {
    if (!values.length) return;
    await this.ctx.db.transaction(async (tx) => {
      // The subscription before the notifications, as everything else locks them.
      const [held] = await tx
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .where(eq(subscriptions.id, subscriptionId))
        .for("key share");
      if (!held) return;
      await tx
        .insert(deliveries)
        .values(values.map((value) => ({ ...value, subscriptionId, fallback: false })))
        .onConflictDoNothing();
    });
    this.kick();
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

  /**
   * These subscriptions are about to be removed: nothing more is sent to them, and this resolves
   * once an attempt in flight to one of them has finished. Call the returned function once the
   * removal has committed, or failed.
   */
  async settle(subscriptionIds: readonly string[]): Promise<() => void> {
    // Marked before anything is awaited: the send loop checks the mark right before it starts an
    // attempt, so it starts none for them after this.
    for (const id of subscriptionIds) this.ending.set(id, (this.ending.get(id) ?? 0) + 1);
    const release = () => {
      for (const id of subscriptionIds) {
        const holds = (this.ending.get(id) ?? 1) - 1;
        if (holds > 0) this.ending.set(id, holds);
        else this.ending.delete(id);
      }
      // What was skipped is gone if the removal committed; if it failed, it is due again.
      if (this.skipped) {
        this.skipped = false;
        this.kick();
      }
    };
    const current = this.inFlight;
    if (current && subscriptionIds.includes(current.subscriptionId)) {
      this.ctx.log.info("waiting for a ChatGPT event delivery in flight", {
        subscription: current.subscriptionId,
      });
      await current.done.catch(() => {});
    }
    return release;
  }

  /** In how many milliseconds, by the database's clock, the next pending delivery is due. */
  async nextDueInMs(): Promise<number | null> {
    const [row] = await this.ctx.db
      .select({
        ms: sql<
          string | null
        >`extract(epoch from (min(${deliveries.nextAttemptAt}) - now())) * 1000`,
      })
      .from(deliveries)
      .where(eq(deliveries.status, "pending"));
    return row?.ms == null ? null : Number(row.ms);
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
          lte(deliveries.nextAttemptAt, sql`now()`),
          // A subscription that lapsed or lost consent gets nothing more: its events wait for the
          // sweep that ends it, which gives them to your devices.
          live,
          consented,
        ),
      )
      .orderBy(asc(deliveries.nextAttemptAt))
      .limit(10);
    let sent = 0;
    for (const delivery of due) {
      if (this.stopped) break;
      // Being removed since it was read: the removal gives it to your devices. Checked with no
      // `await` before `inFlight` is set, so a removal either sees this attempt or stops it.
      if (this.ending.has(delivery.subscriptionId)) {
        this.skipped = true;
        continue;
      }
      const done = this.attempt(delivery);
      this.inFlight = { subscriptionId: delivery.subscriptionId, done };
      try {
        if (await done) sent++;
      } finally {
        this.inFlight = null;
      }
    }
    return sent;
  }

  /** Sends one delivery; false when it was no longer the worker's to send. */
  private async attempt(delivery: Due): Promise<boolean> {
    // Claimed while it is sent, and held: a crash mid-send retries it after the lease, not never.
    // Only while it is still pending and its subscription is live and consented, so one that
    // lapsed or lost consent since it was read gets nothing.
    const [claimed] = await this.ctx.db
      .update(deliveries)
      .set({ nextAttemptAt: fromNow(this.options.webhook.timeoutMs + 30_000) })
      .where(
        and(
          eq(deliveries.id, delivery.id),
          eq(deliveries.status, "pending"),
          exists(
            this.ctx.db
              .select({ id: subscriptions.id })
              .from(subscriptions)
              .where(and(eq(subscriptions.id, deliveries.subscriptionId), live, consented)),
          ),
        ),
      )
      .returning({ id: deliveries.id });
    if (!claimed) return false;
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
      await this.finish(delivery, "http_4xx");
      return true;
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
    if (answer.ok) {
      await this.finish(delivery, null);
      return true;
    }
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
    if (final) {
      await this.finish(delivery, answer.error);
      return true;
    }
    await this.ctx.db.transaction(async (tx) => {
      await tx
        .update(deliveries)
        .set({ attempts, nextAttemptAt: fromNow(this.options.retryDelaysMs[attempts - 1]!) })
        .where(eq(deliveries.id, delivery.id));
      await this.recordFailure(tx, delivery.subscriptionId, answer.error);
    });
    return true;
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
      const [held] = await tx
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .where(eq(subscriptions.id, delivery.subscriptionId))
        .for("update");
      // Removed meanwhile: the removal gave its pending events to your devices.
      if (!held) return null;
      // Whether your devices get it hangs on the event's other deliveries: locked after the
      // subscription, as a removal locks them, so this and a removal of any subscription carrying
      // the event never both leave it to the other. Nothing to decide otherwise, so no lock.
      if (error && delivery.fallback)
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
