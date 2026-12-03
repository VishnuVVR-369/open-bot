import "server-only";
import {
  MOBILE_API_HEADER,
  MOBILE_API_REFUSED,
  MOBILE_API_UNSAID_WORDS,
  MOBILE_API_VERSION,
  mobileApiMismatch,
  mobileApiMismatchWords,
} from "@open-bot/api";
import { nativeWrite } from "./origin";

/**
 * The answer for an Android build that wasn't made for this server (`@open-bot/api`'s
 * `MOBILE_API_VERSION`), or null when the request may go on. It comes before the session check
 * and before anything runs, on everything the phone calls: the API (`/api/rpc`), `authed()`
 * routes, the stream and sign-in.
 *
 * A request that says a number is the phone's, and is checked. One that says none is a browser's
 * and goes on, unless it is a write no browser sent (`nativeWrite`): that is a build older than
 * the check. A read without a number can't be told from a browser's, so it goes on; such a
 * build's first write is refused. `fromPhone` is for a route only the phone calls.
 *
 * A write that says no number can also be a browser's whose `Origin` something removed, so that
 * refusal's words fit either caller; its status, header and shape are the same.
 */
export function mobileVersionRefusal(request: Request, fromPhone = false): Response | null {
  const sent = request.headers.get(MOBILE_API_HEADER);
  if (sent === null && !fromPhone && !nativeWrite(request)) return null;
  const mismatch = mobileApiMismatch(sent);
  if (!mismatch) return null;
  const words =
    sent === null && !fromPhone ? MOBILE_API_UNSAID_WORDS : mobileApiMismatchWords(mismatch).short;
  return Response.json(
    { error: words },
    {
      status: MOBILE_API_REFUSED,
      headers: { [MOBILE_API_HEADER]: String(MOBILE_API_VERSION), "cache-control": "no-store" },
    },
  );
}
