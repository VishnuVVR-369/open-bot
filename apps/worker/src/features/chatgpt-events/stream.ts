// What an event says, which subscriptions a notification reaches, and where in the stream of
// notifications a subscription stands (its cursor).
import {
  chatgptEventSubscriptions as subscriptions,
  chatgptEventDeliveries as deliveries,
  notifications,
  oauthProviderConsent,
  teammates,
  type NotificationKind,
  type Queryable,
} from "@open-bot/db";
import {
  CHATGPT_EVENT_FOR_KIND,
  encodeCursor,
  notificationPath,
  plainText,
  START_CURSOR,
  type ChatgptEventData,
  type ChatgptEventName,
  type EventCursor,
} from "@open-bot/domain";
import { and, asc, desc, eq, gt, inArray, lte, ne, sql, type SQL } from "drizzle-orm";
import type { NotificationEvent } from "../../context";

/** A notification's place in the stream, in microseconds, as Postgres keeps its time. */
export const positionMicros = sql<string>`(extract(epoch from ${notifications.createdAt}) * 1000000)::bigint`;

const position = (cursor: EventCursor) =>
  sql`(${cursor.micros.toString()}::bigint, ${cursor.id}::uuid)`;

/** Notifications after `cursor`. */
export function after(cursor: EventCursor): SQL {
  return sql`(${positionMicros}, ${notifications.id}) > ${position(cursor)}`;
}

/** Notifications before `cursor`. */
function before(cursor: EventCursor): SQL {
  return sql`(${positionMicros}, ${notifications.id}) < ${position(cursor)}`;
}

function cursorOf(row: { micros: string; id: string } | undefined): EventCursor {
  return row ? { micros: BigInt(row.micros), id: row.id } : START_CURSOR;
}

/** The notification kinds an event carries. */
export function kindsOf(event: ChatgptEventName): NotificationKind[] {
  return Object.entries(CHATGPT_EVENT_FOR_KIND)
    .filter(([, name]) => name === event)
    .map(([kind]) => kind as NotificationKind);
}

/** A subscription that hears about `teammateId` (null: open-bot itself). */
export function hears(teammateId: SQL | string | null): SQL {
  if (teammateId === null) return sql`${subscriptions.teammateIds} is null`;
  return sql`(${subscriptions.teammateIds} is null or ${teammateId}::uuid = any(${subscriptions.teammateIds}))`;
}

/** The subscription's ChatGPT client still holds the owner's consent. */
export const consented = sql`exists (select 1 from ${oauthProviderConsent} where ${oauthProviderConsent.clientId} = ${subscriptions.clientId} and ${oauthProviderConsent.userId} = ${subscriptions.userId})`;

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** What an event delivers for a notification: plain text to pass on, and ids for the tools. */
export async function eventData(
  db: Queryable,
  appUrl: string,
  event: NotificationEvent,
): Promise<ChatgptEventData> {
  const [teammate] = event.teammateId
    ? await db
        .select({ name: teammates.name })
        .from(teammates)
        .where(eq(teammates.id, event.teammateId))
    : [];
  const title = clip(plainText(event.title), 300);
  const body = clip(plainText(event.body), 2000);
  return {
    text: body ? `${title}: ${body}` : `${title}.`,
    title,
    body,
    notificationId: event.id,
    teammateId: event.teammateId,
    teammateName: teammate?.name ?? null,
    chatId: event.chatId,
    runId: event.runId,
    url: new URL(notificationPath(event), appUrl).toString(),
    ...(event.approvalId ? { approvalId: event.approvalId } : {}),
    ...(event.approvalKind ? { approvalKind: event.approvalKind } : {}),
    ...(event.takeoverId ? { takeoverId: event.takeoverId } : {}),
    ...(event.pageId ? { pageId: event.pageId } : {}),
  };
}

/**
 * The subscription's safe-to-keep cursor: every notification at or before it was delivered to
 * it, given up on, or never meant for it. With nothing pending it is the newest notification;
 * otherwise the one just before the oldest still pending, so a replay from it misses nothing.
 * `sending` is the delivery whose body carries the cursor, counted as done: with no older event
 * still pending, a resubscribe from the cursor ChatGPT received with an event doesn't replay it.
 * With an older one waiting for a retry, the cursor stays before that one, and so before the
 * event it comes with: a replay from it sends both again, and the receiver drops the repeat by
 * its event id. No single position can be past the newer event without skipping the older one.
 */
export async function watermark(
  db: Queryable,
  subscriptionId: string,
  sending: string | null,
): Promise<string> {
  const [oldest] = await db
    .select({ micros: positionMicros, id: notifications.id })
    .from(deliveries)
    .innerJoin(notifications, eq(notifications.id, deliveries.notificationId))
    .where(
      and(
        eq(deliveries.subscriptionId, subscriptionId),
        eq(deliveries.status, "pending"),
        sending ? ne(deliveries.id, sending) : undefined,
      ),
    )
    .orderBy(asc(notifications.createdAt), asc(notifications.id))
    .limit(1);
  const [previous] = await db
    .select({ micros: positionMicros, id: notifications.id })
    .from(notifications)
    .where(oldest ? before(cursorOf(oldest)) : undefined)
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(1);
  return encodeCursor(cursorOf(previous));
}

/** Notifications of `event` after `cursor`, made after `since` (and before `until`), newest first. */
export async function notificationsAfter(
  db: Queryable,
  input: {
    event: ChatgptEventName;
    teammateIds: string[] | null;
    cursor: EventCursor;
    since: Date;
    until?: Date;
    limit: number;
  },
) {
  return db
    .select()
    .from(notifications)
    .where(
      and(
        inArray(notifications.kind, kindsOf(input.event)),
        input.teammateIds
          ? sql`${notifications.teammateId} = any(${input.teammateIds}::uuid[])`
          : undefined,
        after(input.cursor),
        gt(notifications.createdAt, input.since),
        input.until ? lte(notifications.createdAt, input.until) : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(input.limit);
}
