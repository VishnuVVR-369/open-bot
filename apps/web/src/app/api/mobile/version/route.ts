import { MOBILE_API_VERSION } from "@open-bot/api";
import { mobileVersionRefusal } from "@/lib/server/mobile-version";

export const dynamic = "force-dynamic";

/**
 * Whether this server still refuses an Android build: the one call a build that was refused
 * makes, when you come back to it, to learn that the server and it now match. It needs no
 * session, since the refusal itself comes before one, and says only the server's number.
 */
export function GET(request: Request): Response {
  return (
    mobileVersionRefusal(request, true) ??
    Response.json({ version: MOBILE_API_VERSION }, { headers: { "cache-control": "no-store" } })
  );
}
