import "server-only";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import type { CimdOptions } from "@better-auth/cimd";
import { BASE_URL } from "./auth-config";
import { serverEnv } from "./env";

/**
 * open-bot as an OAuth 2.1 authorization server, so ChatGPT can act for the owner through the MCP
 * endpoint. Only ChatGPT may ask: it names itself by the URL of its client metadata document
 * (CIMD), and no other client can register.
 */

/**
 * The issuer is the site's origin, not Better Auth's `/api/auth`: ChatGPT reads the metadata at
 * the root (`/.well-known/oauth-authorization-server`), and checks `iss` in the redirect against it.
 */
export const ISSUER = new URL(BASE_URL).origin;

/** The MCP endpoint, and the resource every token ChatGPT gets is bound to (its `aud`). */
export const MCP_RESOURCE = `${ISSUER}/api/mcp`;

/** The one scope a token for `/api/mcp` carries: act for the owner there. */
export const MCP_SCOPE = "openbot";

/**
 * What a client may ask for. `offline_access` gets a refresh token, so ChatGPT stays connected
 * past the hour an access token lasts; `openid` lets `/.well-known/openid-configuration` answer.
 */
export const OAUTH_SCOPES = ["openid", "offline_access", MCP_SCOPE] as const;

/** The scopes the 401 challenge names, which an MCP client asks for when it signs in. */
export const CHALLENGE_SCOPES = [MCP_SCOPE, "offline_access"] as const;

const CHATGPT_ORIGIN = "https://chatgpt.com";
/** `/oauth/client.json`, or the callback-specific `/oauth/{callback_id}/client.json`. */
const CHATGPT_CLIENT_PATH = /^\/oauth\/(?:[A-Za-z0-9_-]{1,128}\/)?client\.json$/;

/**
 * Whether `clientId` is one of ChatGPT's client metadata documents: the stable
 * `https://chatgpt.com/oauth/client.json`, or the callback-specific
 * `https://chatgpt.com/oauth/{callback_id}/client.json` it falls back to. Exact, so no other host,
 * port, query, credentials or path passes.
 */
export function isChatgptClientId(clientId: string): boolean {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  return (
    url.origin === CHATGPT_ORIGIN &&
    url.href === `${CHATGPT_ORIGIN}${url.pathname}` &&
    CHATGPT_CLIENT_PATH.test(url.pathname)
  );
}

/**
 * Fetches a client metadata document. In production, Better Auth's transport, which resolves the
 * host once, refuses private addresses and never follows a redirect. With `CHATGPT_BASE_URL` set
 * (tests only; production refuses to start with it), ChatGPT's documents come from that stand-in.
 */
export function clientMetadataFetch(
  standIn = serverEnv.chatgptBaseUrl,
): CimdOptions["fetchClientMetadataResource"] {
  if (!standIn) return fetchClientMetadataResource;
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.origin !== CHATGPT_ORIGIN) return fetchClientMetadataResource(input, init);
    return fetch(`${standIn}${url.pathname}`, { ...init, redirect: "manual" });
  };
}
