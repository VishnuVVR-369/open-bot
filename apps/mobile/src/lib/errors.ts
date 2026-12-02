type CallError = { code?: unknown; message?: unknown; status?: unknown; defined?: unknown };

const callError = (error: unknown): CallError | undefined =>
  error && typeof error === "object" && "code" in error ? (error as CallError) : undefined;

/** What to tell you when a call failed: the server's own words, or that it couldn't be reached. */
export function errorMessage(error: unknown, fallback = "Something went wrong."): string {
  const call = callError(error);
  if (call) {
    if (call.code === "INTERNAL_SERVER_ERROR") return fallback;
    if (isMissingProcedure(error)) {
      return "This open-bot server is out of date. Deploy the latest version to use the app.";
    }
    // A failure from something in front of the API, like the host while open-bot restarts.
    if (call.defined === false && typeof call.status === "number" && call.status >= 500) {
      return "open-bot isn't answering right now. Try again in a moment.";
    }
    if (typeof call.message === "string" && call.message) return call.message;
  }
  if (isConnectionFailure(error)) return "Couldn't reach open-bot. Check your connection.";
  return fallback;
}

/**
 * The request never got an answer: no connection, or it dropped before the answer came. Standard
 * fetch rejects with a `TypeError`; Expo's, which the phone's global `fetch` is, with its own
 * `FetchError`, whose message starts "fetch failed:" (it isn't exported to check its class).
 */
export function isConnectionFailure(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof Error && error.message.startsWith("fetch failed"))
  );
}

/**
 * A 404 the API didn't send itself: the server answering doesn't have this procedure, because it
 * is older than the phone's API.
 */
export function isMissingProcedure(error: unknown): boolean {
  const call = callError(error);
  return call?.code === "NOT_FOUND" && call.defined === false;
}

/** The server said what you asked for isn't there (archived, or deleted): asking again won't help. */
export function isGone(error: unknown): boolean {
  const call = callError(error);
  return call?.code === "NOT_FOUND" && call.defined === true;
}

/**
 * What you opened isn't there: it's gone, or the link's id was turned down as one that can't
 * exist (a mistyped or truncated link). Either way the screen says "not found", not "try again".
 */
export function isNotFound(error: unknown): boolean {
  return isGone(error) || callError(error)?.code === "BAD_REQUEST";
}

/**
 * The server refused because what you acted on changed since you loaded it (`STATE_CONFLICT`):
 * reload it, rather than sending the same thing again.
 */
export function isStateConflict(error: unknown): boolean {
  return callError(error)?.code === "STATE_CONFLICT";
}

export function isUnauthorized(error: unknown): boolean {
  return callError(error)?.code === "UNAUTHORIZED";
}

/**
 * What the server answered to a failed call, its HTTP status and error code, or neither when no
 * answer came.
 */
export function callAnswer(error: unknown): { status?: number; code?: string } {
  const call = callError(error);
  return {
    ...(typeof call?.status === "number" ? { status: call.status } : {}),
    ...(typeof call?.code === "string" ? { code: call.code } : {}),
  };
}

/**
 * Whether trying again could work: the connection dropped or the server failed. A request the
 * server turned down (signed out, gone, not allowed) fails the same way every time.
 */
export function isRetryable(error: unknown): boolean {
  const status = callError(error)?.status;
  return typeof status !== "number" || status >= 500;
}

/**
 * A file request that failed, shaped like the API's own errors: the server's words show, a
 * missing file isn't asked for again, and a lost session signs you out.
 */
export class FileError extends Error {
  readonly defined = true;
  readonly code: string;
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.code =
      status === 401 ? "UNAUTHORIZED" : status >= 500 ? "INTERNAL_SERVER_ERROR" : "FILE_ERROR";
  }
}
