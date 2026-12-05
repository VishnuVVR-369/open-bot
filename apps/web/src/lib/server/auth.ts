import "server-only";
import { cimd } from "@better-auth/cimd";
import { expo } from "@better-auth/expo";
import { mcp } from "@better-auth/mcp";
import { passkey } from "@better-auth/passkey";
import { schema } from "@open-bot/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { jwt } from "better-auth/plugins";
import { inArray } from "drizzle-orm";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@open-bot/domain";
import { BASE_URL, defaultPasskeyName, passkeyConfig, TRUSTED_ORIGINS } from "./auth-config";
import { authLog } from "./auth-log";
import { db } from "./db";
import { serverEnv } from "./env";
import {
  clientMetadataFetch,
  isChatgptClientId,
  ISSUER,
  MCP_RESOURCE,
  OAUTH_SCOPES,
} from "./oauth-provider";
import { noteUserVerification, passkeyReset } from "./passkey-reset";

/** Where the OAuth flow sends the owner to sign in, and to allow or deny ChatGPT. */
export const OAUTH_LOGIN_PAGE = "/login";
export const OAUTH_CONSENT_PAGE = "/oauth/consent";

/**
 * Endpoints the OAuth provider brings that open-bot never uses: managing clients by hand and
 * dynamic registration. ChatGPT only authorizes, gets and refreshes tokens, and revokes them.
 * `/token` is the JWT plugin's session token, which an OAuth provider must not serve.
 */
const UNUSED_PATHS = [
  "/token",
  "/oauth2/register",
  "/oauth2/create-client",
  "/oauth2/get-client",
  "/oauth2/get-clients",
  "/oauth2/update-client",
  "/oauth2/delete-client",
  "/oauth2/client/rotate-secret",
  "/oauth2/client/rotate-keys",
  "/oauth2/update-consent",
  "/admin/oauth2/create-client",
  "/admin/oauth2/update-client",
];

export const auth = betterAuth({
  baseURL: BASE_URL,
  secret: serverEnv.betterAuthSecret,
  logger: { log: authLog },
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.user,
      session: schema.session,
      account: schema.account,
      verification: schema.verification,
      passkey: schema.passkey,
      jwks: schema.jwks,
      oauthClient: schema.oauthProviderClient,
      oauthResource: schema.oauthProviderResource,
      oauthClientResource: schema.oauthProviderClientResource,
      oauthRefreshToken: schema.oauthProviderRefreshToken,
      oauthAccessToken: schema.oauthProviderAccessToken,
      oauthConsent: schema.oauthProviderConsent,
      oauthClientAssertion: schema.oauthProviderClientAssertion,
    },
  }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: PASSWORD_MIN_LENGTH,
    maxPasswordLength: PASSWORD_MAX_LENGTH,
  },
  session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
  trustedOrigins: TRUSTED_ORIGINS,
  disabledPaths: UNUSED_PATHS,
  plugins: [
    passkey({
      ...passkeyConfig(),
      // Name a passkey the browser didn't name; the phone app sends its model.
      registration: {
        afterVerification: ({ ctx, verification }) => ({
          name: defaultPasskeyName({
            aaguid: verification.registrationInfo?.aaguid,
            userAgent: ctx.headers?.get("user-agent"),
          }),
        }),
      },
      // A passkey sign-in that verified you opens a short window to set a new password.
      authentication: { afterVerification: noteUserVerification },
    }),
    passkeyReset(),
    // The phone app: its requests carry their origin in `expo-origin`.
    expo(),
    // ChatGPT acting for the owner (`/api/mcp`): access tokens are JWTs signed with these keys.
    jwt({ disableSettingJwtHeader: true, jwt: { issuer: ISSUER } }),
    mcp({
      resource: MCP_RESOURCE,
      loginPage: OAUTH_LOGIN_PAGE,
      consentPage: OAUTH_CONSENT_PAGE,
      scopes: [...OAUTH_SCOPES],
      grantTypes: ["authorization_code", "refresh_token"],
      // Clients come only from ChatGPT's metadata documents; nobody manages them by hand.
      clientPrivileges: () => false,
    }),
    cimd({
      fetchClientMetadataResource: clientMetadataFetch(),
      metadataProfile: "mcp-2026-07-28",
      isMetadataDocumentUrlAllowed: isChatgptClientId,
    }),
    nextCookies(),
  ],
  databaseHooks: {
    user: {
      create: {
        // open-bot belongs to one person: only the owner's email, and only one account.
        before: async (user) => {
          if (!serverEnv.ownerEmail || user.email.toLowerCase() !== serverEnv.ownerEmail) {
            throw new APIError("FORBIDDEN", { message: "This open-bot belongs to someone else." });
          }
          if ((await db.$count(schema.user)) > 0)
            throw new APIError("FORBIDDEN", { message: "The owner account already exists." });
          return { data: user };
        },
      },
    },
  },
});

export type Session = typeof auth.$Infer.Session;

/**
 * Takes ChatGPT's access away: deletes its clients, which deletes their consents and tokens with
 * them. A JWT already issued stays valid until it expires, so `/api/mcp` also refuses a token
 * whose client no longer has the owner's consent. Returns how many clients it deleted.
 */
export async function revokeChatgptClients(): Promise<number> {
  const clients = await db
    .select({ clientId: schema.oauthProviderClient.clientId })
    .from(schema.oauthProviderClient);
  const chatgpt = clients.map((client) => client.clientId).filter(isChatgptClientId);
  if (!chatgpt.length) return 0;
  await db
    .delete(schema.oauthProviderClient)
    .where(inArray(schema.oauthProviderClient.clientId, chatgpt));
  return chatgpt.length;
}
