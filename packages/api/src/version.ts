/**
 * The one check that an Android build and the server it talks to were made for each other.
 *
 * All services deploy from one commit and nothing keeps an old phone build working, so the phone
 * says the number it was built with on every request, and the server refuses a request whose
 * number isn't its own, before anything else runs. The phone then shows one screen that says
 * which side to update, instead of failing in odd ways.
 *
 * Bump `MOBILE_API_VERSION` by one, in the same pull request, whenever a change would break a
 * phone build made before it: a procedure, route or field the phone uses is removed or renamed or
 * changes its meaning, an input gains a required field, an output loses one, or the stream, the
 * upload headers or the push payload change shape. A change the phone never sees (web only,
 * worker only, a new optional field) leaves it alone: a web deploy must not force a reinstall.
 */
export const MOBILE_API_VERSION = 1;

/**
 * On a request: the number the phone was built with. On a refusal: the number the server runs.
 */
export const MOBILE_API_HEADER = "x-openbot-mobile-api";

/** The status of a refusal (Upgrade Required). With `MOBILE_API_HEADER`, it is this check's. */
export const MOBILE_API_REFUSED = 426;

/** The header every request from the phone carries. */
export function mobileApiHeaders(version: number = MOBILE_API_VERSION): Record<string, string> {
  return { [MOBILE_API_HEADER]: String(version) };
}

/** The number a header says, or null when it says none (missing, or not a whole number). */
export function parseMobileApiVersion(value: string | null | undefined): number | null {
  if (!value || !/^(0|[1-9]\d{0,8})$/.test(value)) return null;
  return Number(value);
}

/** The two numbers of a build and a server that don't match. */
export interface MobileApiMismatch {
  /** The number the phone was built with; null when a request said none. */
  app: number | null;
  server: number;
}

/**
 * The server's side: the mismatch when a request that said `sent` must be refused, or null when
 * it is this server's number. A request that says no number is older than the check itself.
 */
export function mobileApiMismatch(
  sent: string | null | undefined,
  server: number = MOBILE_API_VERSION,
): MobileApiMismatch | null {
  const app = parseMobileApiVersion(sent);
  return app === server ? null : { app, server };
}

/**
 * The phone's side: the mismatch an answer reports, or null when the answer is anything else.
 * Only the refusal's own status together with the server's number counts, so no other failure
 * (offline, a server error, a lost session) can be taken for it.
 */
export function readMobileApiRefusal(
  status: number,
  header: string | null | undefined,
  app: number = MOBILE_API_VERSION,
): MobileApiMismatch | null {
  if (status !== MOBILE_API_REFUSED) return null;
  const server = parseMobileApiVersion(header);
  return server === null || server === app ? null : { app, server };
}

/**
 * The words of a refusal for a write that said no number at all. It is a build older than the
 * check, or a browser whose `Origin` header something removed (a privacy extension, a setting),
 * and the server can't tell which, so the words blame neither. The phone never shows them: it
 * words a refusal from the two numbers (`mobileApiMismatchWords`).
 */
export const MOBILE_API_UNSAID_WORDS =
  "open-bot can't tell what sent this request. In a browser, let this site send the Origin header. On the Android app, install the latest build.";

/** Which side has to change: the phone's build is older than the server, or newer. */
export function mobileApiBehind({ app, server }: MobileApiMismatch): "app" | "server" {
  return app === null || app < server ? "app" : "server";
}

/**
 * What to tell you about a mismatch: the only place that words either state. `title` and `body`
 * are the screen, `detail` its small print, and `short` is one line for a notification or a log.
 */
export function mobileApiMismatchWords(mismatch: MobileApiMismatch): {
  title: string;
  body: string;
  detail: string;
  short: string;
} {
  const detail = `App ${mismatch.app ?? "without a number"} · Server ${mismatch.server}`;
  if (mobileApiBehind(mismatch) === "app")
    return {
      title: "Update the app",
      body: "This build is older than your open-bot server, so the two can't work together. Install the latest build to carry on.",
      detail,
      short: "This build is older than your open-bot server. Install the latest build.",
    };
  return {
    title: "The server is behind",
    body: "This build is newer than your open-bot server. Deploy the latest version, or wait for the deploy to finish.",
    detail,
    short: "This build is newer than your open-bot server. Deploy the latest version.",
  };
}
