import "server-only";
import {
  approvals,
  chatgptEventSubscriptions,
  messageDispatches,
  messages,
  oauthProviderConsent,
  oauthProviderRefreshToken,
  runs,
  teammates,
} from "@open-bot/db";
import type { ChatgptAccessView } from "@open-bot/api";
import { ACTIVE_RUN_STATUSES } from "@open-bot/domain";
import { and, asc, desc, eq, gt, inArray, max, notInArray } from "drizzle-orm";
import { db } from "@/lib/server/db";
import { isChatgptClientId } from "@/lib/server/oauth-provider";

/**
 * Whether ChatGPT can act for you: a ChatGPT client holds your consent. A client discovers itself
 * from its metadata URL, so there can be more than one (the stable one and a callback-specific
 * one); you see them as one connection.
 */
export async function getChatgptAccess(): Promise<ChatgptAccessView> {
  const consents = await db
    .select({
      clientId: oauthProviderConsent.clientId,
      userId: oauthProviderConsent.userId,
      createdAt: oauthProviderConsent.createdAt,
    })
    .from(oauthProviderConsent);
  const chatgpt = consents.filter((consent) => isChatgptClientId(consent.clientId));
  if (!chatgpt.length)
    return { connected: false, connectedAt: null, lastActiveAt: null, alertsToChatgpt: false };
  // A refresh token is made on connecting and on every refresh, about hourly while ChatGPT works.
  const [tokens] = await db
    .select({ last: max(oauthProviderRefreshToken.createdAt) })
    .from(oauthProviderRefreshToken)
    .where(
      inArray(
        oauthProviderRefreshToken.clientId,
        chatgpt.map((consent) => consent.clientId),
      ),
    );
  // The worker sends events only to a live subscription whose client still holds consent.
  const listening = await db
    .select({
      clientId: chatgptEventSubscriptions.clientId,
      userId: chatgptEventSubscriptions.userId,
    })
    .from(chatgptEventSubscriptions)
    .where(gt(chatgptEventSubscriptions.refreshBefore, new Date()));
  const alertsToChatgpt = listening.some((subscription) =>
    chatgpt.some(
      (consent) =>
        consent.clientId === subscription.clientId && consent.userId === subscription.userId,
    ),
  );
  const connectedAt = chatgpt
    .map((consent) => consent.createdAt)
    .filter((at): at is Date => at !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  return {
    connected: true,
    connectedAt: connectedAt?.toISOString() ?? null,
    lastActiveAt: tokens?.last?.toISOString() ?? null,
    alertsToChatgpt,
  };
}

/** Whether `clientId`, one of ChatGPT's, still holds `userId`'s consent. */
export async function hasChatgptConsent(clientId: string, userId: string): Promise<boolean> {
  if (!isChatgptClientId(clientId)) return false;
  const [consent] = await db
    .select({ id: oauthProviderConsent.id })
    .from(oauthProviderConsent)
    .where(
      and(eq(oauthProviderConsent.clientId, clientId), eq(oauthProviderConsent.userId, userId)),
    )
    .limit(1);
  return consent !== undefined;
}

/**
 * A teammate's runs, by id: the one it is on (the newest that started, else none), the ones
 * waiting their turn (oldest first), and the newest that ended.
 */
export async function teammateRunIds(
  teammateId: string,
): Promise<{ current: string | null; queued: string[]; last: string | null }> {
  const [active, [last]] = await Promise.all([
    db
      .select({ id: runs.id, status: runs.status })
      .from(runs)
      .where(and(eq(runs.teammateId, teammateId), inArray(runs.status, [...ACTIVE_RUN_STATUSES])))
      .orderBy(asc(runs.createdAt)),
    db
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(eq(runs.teammateId, teammateId), notInArray(runs.status, [...ACTIVE_RUN_STATUSES])),
      )
      .orderBy(desc(runs.createdAt))
      .limit(1),
  ]);
  return {
    current: active.findLast((run) => run.status !== "queued")?.id ?? null,
    queued: active.filter((run) => run.status === "queued").map((run) => run.id),
    last: last?.id ?? null,
  };
}

/**
 * The run a message you sent went to, for one teammate: the run it started, or the running one it
 * joined. Null while it is still being delivered.
 */
export async function messageRun(
  messageId: string,
  teammateId: string,
): Promise<{ runId: string; joined: boolean } | null> {
  const [dispatch] = await db
    .select({ runId: messageDispatches.runId, kind: messageDispatches.kind })
    .from(messageDispatches)
    .where(
      and(eq(messageDispatches.messageId, messageId), eq(messageDispatches.teammateId, teammateId)),
    );
  if (!dispatch?.runId) return null;
  return { runId: dispatch.runId, joined: dispatch.kind === "steer" };
}

/**
 * The message a ChatGPT request became, if it was sent: where it went and the teammates it reached
 * so far, first first. Null when it wasn't sent.
 */
export async function sentMessage(clientId: string) {
  const [message] = await db
    .select({
      id: messages.id,
      chatId: messages.chatId,
      text: messages.text,
      mentions: messages.mentions,
    })
    .from(messages)
    .where(eq(messages.clientId, clientId));
  if (!message) return null;
  const reached = await db
    .select({ id: teammates.id, name: teammates.name })
    .from(messageDispatches)
    .innerJoin(teammates, eq(teammates.id, messageDispatches.teammateId))
    .where(eq(messageDispatches.messageId, message.id))
    .orderBy(asc(messageDispatches.createdAt));
  return { ...message, reached };
}
export type SentMessage = NonNullable<Awaited<ReturnType<typeof sentMessage>>>;

/** One approval, as ChatGPT names and decides it, or null. */
export async function findApproval(approvalId: string) {
  const [row] = await db
    .select({
      id: approvals.id,
      teammateId: approvals.teammateId,
      chatId: approvals.chatId,
      title: approvals.title,
      status: approvals.status,
    })
    .from(approvals)
    .where(eq(approvals.id, approvalId));
  return row ?? null;
}
