import "server-only";
import { oauthProviderConsent, oauthProviderRefreshToken } from "@open-bot/db";
import type { ChatgptAccessView } from "@open-bot/api";
import { and, eq, inArray, max } from "drizzle-orm";
import { db } from "@/lib/server/db";
import { isChatgptClientId } from "@/lib/server/oauth-provider";

/**
 * Whether ChatGPT can act for you: a ChatGPT client holds your consent. A client discovers itself
 * from its metadata URL, so there can be more than one (the stable one and a callback-specific
 * one); you see them as one connection.
 */
export async function getChatgptAccess(): Promise<ChatgptAccessView> {
  const consents = await db
    .select({ clientId: oauthProviderConsent.clientId, createdAt: oauthProviderConsent.createdAt })
    .from(oauthProviderConsent);
  const chatgpt = consents.filter((consent) => isChatgptClientId(consent.clientId));
  if (!chatgpt.length) return { connected: false, connectedAt: null, lastActiveAt: null };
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
  const connectedAt = chatgpt
    .map((consent) => consent.createdAt)
    .filter((at): at is Date => at !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  return {
    connected: true,
    connectedAt: connectedAt?.toISOString() ?? null,
    lastActiveAt: tokens?.last?.toISOString() ?? null,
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
