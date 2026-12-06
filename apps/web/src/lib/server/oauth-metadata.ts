import "server-only";
import { auth } from "./auth";
import { CHALLENGE_SCOPES } from "./oauth-provider";

const PROTECTED_RESOURCE = "/.well-known/oauth-protected-resource";

/**
 * The OAuth discovery documents ChatGPT reads at the site's root. Better Auth builds each one when
 * a request for its path reaches its handler: the authorization server's metadata and OpenID
 * configuration (for the issuer, the site's origin) and the MCP endpoint's protected resource
 * metadata (RFC 9728), at `/.well-known/oauth-protected-resource` and its `/api/mcp` alias.
 * Public, like every `.well-known` file. A HEAD request gets Better Auth's answer as it is.
 */
export async function discoveryDocument(request: Request): Promise<Response> {
  const response = await auth.handler(request);
  if (request.method !== "GET" || !response.ok) return response;
  const metadata = (await response.json()) as Record<string, unknown>;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return Response.json(rewriteMetadata(new URL(request.url).pathname, metadata), { headers });
}

/**
 * What open-bot changes in Better Auth's discovery documents:
 *
 * - The protected resource metadata also lists `offline_access`, as the 401 challenge does. An
 *   MCP client asks for the scopes it finds there, and only a grant with `offline_access` gets a
 *   refresh token; without one ChatGPT would have to ask the owner again every hour.
 * - The authorization server's documents don't name an `end_session_endpoint`: RP-initiated
 *   logout is off (`UNUSED_PATHS` in `auth.ts`), so the endpoint would answer 404.
 */
export function rewriteMetadata(
  pathname: string,
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  if (pathname.startsWith(PROTECTED_RESOURCE))
    return { ...metadata, scopes_supported: [...CHALLENGE_SCOPES] };
  const { end_session_endpoint: _off, ...rest } = metadata;
  return rest;
}
