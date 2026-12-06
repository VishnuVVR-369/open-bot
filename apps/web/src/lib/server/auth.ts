import "server-only";
import { cimd } from "@better-auth/cimd";
import { expo } from "@better-auth/expo";
import { mcp } from "@better-auth/mcp";
import { passkey } from "@better-auth/passkey";
import { schema } from "@open-bot/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { jwt } from "better-auth/plugins";
import { inArray, like } from "drizzle-orm";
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
  promptWithConsent,
} from "./oauth-provider";
import { noteUserVerification, passkeyReset } from "./passkey-reset";
import { usableSigningKeys } from "./signing-keys";

/** Where the OAuth flow sends the owner to sign in, and to allow or deny ChatGPT. */
export const OAUTH_LOGIN_PAGE = "/login";
export const OAUTH_CONSENT_PAGE = "/oauth/consent";

/**
 * Endpoints the OAuth provider brings that open-bot never uses: managing clients and consents by
 * hand, dynamic registration, reading a client's public fields, and RP-initiated logout. ChatGPT
 * only authorizes, gets and refreshes tokens, and revokes them; the consent page answers through
 * `/oauth2/consent`, and sign-in continues through `/oauth2/continue`. `/token` is the JWT
 * plugin's session token, which an OAuth provider must not serve.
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
  "/oauth2/get-consent",
  "/oauth2/get-consents",
  "/oauth2/update-consent",
  "/oauth2/delete-consent",
  "/oauth2/public-client",
  "/oauth2/public-client-prelogin",
  "/oauth2/end-session",
  "/oauth2/end-session/confirm",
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
    jwt({
      disableSettingJwtHeader: true,
      jwt: { issuer: ISSUER },
      // A key from before a change of BETTER_AUTH_SECRET is left out, and a new one made.
      adapter: { getJwks: usableSigningKeys() },
    }),
    mcp({
      resource: MCP_RESOURCE,
      loginPage: OAUTH_LOGIN_PAGE,
      consentPage: OAUTH_CONSENT_PAGE,
      scopes: [...OAUTH_SCOPES],
      grantTypes: ["authorization_code", "refresh_token"],
      // Clients come only from ChatGPT's metadata documents; nobody manages them by hand.
      clientPrivileges: () => false,
      // ChatGPT's metadata document declares `private_key_jwt`, the only way it authenticates.
      advertisedMetadata: { token_endpoint_auth_methods_supported: ["private_key_jwt"] },
    }),
    cimd({
      fetchClientMetadataResource: clientMetadataFetch(),
      metadataProfile: "mcp-2026-07-28",
      isMetadataDocumentUrlAllowed: isChatgptClientId,
    }),
    nextCookies(),
  ],
  hooks: { before: alwaysAskConsent() },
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
 * Every authorization request ChatGPT starts shows the consent page, even after you allowed it
 * (`promptWithConsent`): anyone can send you a link that asks for access for their own ChatGPT.
 * A request object (`request`, `request_uri`) could carry its own `prompt` past this, so one is
 * refused; Better Auth doesn't support them anyway.
 *
 * Only a request to `/oauth2/authorize` itself is changed. Better Auth resumes the same endpoint
 * after you sign in and after you answer the consent page, with the request it signed into those
 * pages: that one already says `consent`, and after Allow it no longer does, so the code is issued.
 */
function alwaysAskConsent() {
  return createAuthMiddleware(async (ctx) => {
    if (ctx.path !== "/oauth2/authorize") return;
    if (ctx.request && !new URL(ctx.request.url).pathname.endsWith("/oauth2/authorize")) return;
    const fromBody = (ctx.request?.method ?? ctx.method) === "POST";
    const params: Record<string, unknown> = { ...(fromBody ? ctx.body : ctx.query) };
    for (const name of ["request", "request_uri"])
      if (name in params || (ctx.query && name in ctx.query))
        throw new APIError("BAD_REQUEST", {
          error: "invalid_request",
          error_description: `${name} is not supported`,
        });
    const asked = { ...params, prompt: promptWithConsent(params.prompt) };
    return { context: fromBody ? { body: asked } : { query: asked } };
  });
}

/**
 * Takes ChatGPT's access away: deletes its clients, which deletes their consents and tokens with
 * them, and the authorization codes it hasn't exchanged yet. A JWT already issued stays valid
 * until it expires, so `/api/mcp` also refuses a token whose client no longer has the owner's
 * consent. Returns how many clients it deleted.
 */
export async function revokeChatgptClients(): Promise<number> {
  return db.transaction(async (tx) => {
    const clients = await tx
      .select({ clientId: schema.oauthProviderClient.clientId })
      .from(schema.oauthProviderClient);
    const chatgpt = clients.map((client) => client.clientId).filter(isChatgptClientId);
    if (chatgpt.length)
      await tx
        .delete(schema.oauthProviderClient)
        .where(inArray(schema.oauthProviderClient.clientId, chatgpt));
    // A code lives up to 10 minutes in `verification`, apart from the client; at the token
    // endpoint the client would be read again from ChatGPT's document and the code honored.
    const codes = await tx
      .select({ id: schema.verification.id, value: schema.verification.value })
      .from(schema.verification)
      .where(like(schema.verification.value, `{"type":"authorization_code",%`));
    const pending = codes.filter((code) => isChatgptClientId(codeClientId(code.value)));
    if (pending.length)
      await tx.delete(schema.verification).where(
        inArray(
          schema.verification.id,
          pending.map((code) => code.id),
        ),
      );
    return chatgpt.length;
  });
}

/** The client an authorization code was issued to, from the row Better Auth keeps for it. */
function codeClientId(value: string): string {
  try {
    const clientId = (JSON.parse(value) as { query?: { client_id?: unknown } }).query?.client_id;
    return typeof clientId === "string" ? clientId : "";
  } catch {
    return "";
  }
}
