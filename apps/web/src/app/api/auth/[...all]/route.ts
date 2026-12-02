import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/server/auth";
import { mobileVersionRefusal } from "@/lib/server/mobile-version";

const handlers = toNextJsHandler(auth);

/**
 * Sign-in and the session, for the browser and the phone. An Android build that wasn't made for
 * this server is refused here too, before Better Auth runs: it is told to update before it signs
 * in, and a session that ended is never mistaken for the reason it can't go on.
 */
const versioned =
  (handler: (request: Request) => Promise<Response>) =>
  (request: Request): Promise<Response> => {
    const refused = mobileVersionRefusal(request);
    return refused ? Promise.resolve(refused) : handler(request);
  };

export const GET = versioned(handlers.GET);
export const POST = versioned(handlers.POST);
