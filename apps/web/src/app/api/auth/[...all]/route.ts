import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/server/auth";
import { mobileVersionRefusal } from "@/lib/server/mobile-version";

const handlers = toNextJsHandler(auth);

/**
 * OAuth endpoints ChatGPT's servers call: no browser and no phone, so no `Origin` and no build
 * number. Each authenticates the caller itself (a client assertion, or the token it revokes).
 */
const OAUTH_SERVER_PATHS = new Set([
  "/api/auth/oauth2/token",
  "/api/auth/oauth2/revoke",
  "/api/auth/oauth2/introspect",
]);

/**
 * Sign-in and the session, for the browser and the phone. An Android build that wasn't made for
 * this server is refused here too, before Better Auth runs: it is told to update before it signs
 * in, and a session that ended is never mistaken for the reason it can't go on. ChatGPT's servers
 * calling the OAuth endpoints are not the phone, and are let through.
 */
const versioned =
  (handler: (request: Request) => Promise<Response>) =>
  (request: Request): Promise<Response> => {
    const refused = OAUTH_SERVER_PATHS.has(new URL(request.url).pathname)
      ? null
      : mobileVersionRefusal(request);
    return refused ? Promise.resolve(refused) : handler(request);
  };

export const GET = versioned(handlers.GET);
export const POST = versioned(handlers.POST);
