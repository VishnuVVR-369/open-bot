// ChatGPT's subscriptions to open-bot's events (MCP Events, webhook delivery), and each event's
// delivery to them.
import {
  CHATGPT_DELIVERY_ERRORS,
  CHATGPT_DELIVERY_STATUSES,
  CHATGPT_EVENT_NAMES,
  type ChatgptDeliveryError,
  type ChatgptDeliveryStatus,
  type ChatgptEventData,
  type ChatgptEventName,
} from "@open-bot/domain";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { createdAt, oneOf } from "./columns";
import { notifications } from "./notifications";

/**
 * One subscription ChatGPT made with `events/subscribe`, after its callback echoed open-bot's
 * challenge: a row exists only once the callback is verified. The id is derived from the
 * subscription's key (the ChatGPT client and user, the callback URL, the event and its
 * arguments), so subscribing again refreshes the row in place. It lives until `refresh_before`
 * unless ChatGPT subscribes again first.
 */
export const chatgptEventSubscriptions = pgTable(
  "chatgpt_event_subscriptions",
  {
    id: text("id").primaryKey(),
    /** The ChatGPT OAuth client (`azp`) that subscribed. Disconnect removes its subscriptions. */
    clientId: text("client_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    event: text("event").$type<ChatgptEventName>().notNull(),
    /** The subscription's arguments as ChatGPT sent them, part of its key. */
    arguments: jsonb("arguments").$type<Record<string, unknown>>().notNull(),
    /** The teammates the arguments name, resolved to ids; null hears about everything. */
    teammateIds: uuid("teammate_ids").array(),
    callbackUrl: text("callback_url").notNull(),
    /** The `whsec_` secret deliveries are signed with, encrypted with `ENCRYPTION_KEY`. */
    secretEncrypted: text("secret_encrypted").notNull(),
    /**
     * The secret a refresh replaced, still signed with (alongside the new one) until
     * `previous_secret_until`, so deliveries in flight verify under either.
     */
    previousSecretEncrypted: text("previous_secret_encrypted"),
    previousSecretUntil: timestamp("previous_secret_until", { withTimezone: true }),
    refreshBefore: timestamp("refresh_before", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    refreshedAt: timestamp("refreshed_at", { withTimezone: true }).notNull().defaultNow(),
    lastDeliveryAt: timestamp("last_delivery_at", { withTimezone: true }),
    lastError: text("last_error").$type<ChatgptDeliveryError>(),
    failedSince: timestamp("failed_since", { withTimezone: true }),
  },
  (table) => [
    check("chatgpt_event_subscriptions_event", oneOf(table.event, CHATGPT_EVENT_NAMES)),
    check(
      "chatgpt_event_subscriptions_last_error",
      oneOf(table.lastError, CHATGPT_DELIVERY_ERRORS),
    ),
    index("chatgpt_event_subscriptions_event_idx").on(table.event),
  ],
);

/**
 * One event on its way to one subscription. A pending row is retried until `attempts` run out,
 * and survives a restart; a finished one is kept a day, then swept.
 */
export const chatgptEventDeliveries = pgTable(
  "chatgpt_event_deliveries",
  {
    /** Also the delivery's `webhook-id` (`msg_` and these hex digits), the same on every retry. */
    id: uuid("id").primaryKey().defaultRandom(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => chatgptEventSubscriptions.id, { onDelete: "cascade" }),
    notificationId: uuid("notification_id")
      .notNull()
      .references(() => notifications.id, { onDelete: "cascade" }),
    /** The event's `data`, as delivered. */
    data: jsonb("data").$type<ChatgptEventData>().notNull(),
    /**
     * Whether your phone and browsers get the notification if this delivery fails for good.
     * False for a replay: they had it already.
     */
    fallback: boolean("fallback").notNull(),
    status: text("status").$type<ChatgptDeliveryStatus>().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    check("chatgpt_event_deliveries_status", oneOf(table.status, CHATGPT_DELIVERY_STATUSES)),
    index("chatgpt_event_deliveries_due_idx").on(table.status, table.nextAttemptAt),
    // One delivery per event and subscription, however it was queued (live or by a replay).
    uniqueIndex("chatgpt_event_deliveries_subscription_notification_idx").on(
      table.subscriptionId,
      table.notificationId,
    ),
    index("chatgpt_event_deliveries_notification_idx").on(table.notificationId),
  ],
);
