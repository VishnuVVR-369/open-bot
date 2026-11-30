import type { UploadAnswer } from "@open-bot/api";
import { callAnswer, errorMessage, isGone, isUnauthorized } from "../../../lib/errors";

/** How an attempt to send an outbox message ended, when it didn't. */
export type AttemptFailure =
  /** It may pass (no connection, no answer in time, the server failing): try again later. */
  | { kind: "retry"; message: string }
  /**
   * The server refused it, and will again: it stays with Retry and Delete. `wholeChat` when the
   * reason is the chat's (archived or deleted), so every message waiting for it is refused too.
   */
  | { kind: "failed"; message: string; wholeChat: boolean }
  /** The session is gone: the app signs out, which clears the outbox. */
  | { kind: "signedOut" };

const UNREACHABLE = "Couldn't reach open-bot. Trying again.";
/** The server's own words for its failure are an internal detail, not something to act on. */
const SERVER_FAILED = "open-bot had a problem. Trying again.";

/**
 * Sort a failed `chats.send`. No answer at all (offline, the connection dropped, our timeout)
 * says nothing about the message, so it's tried again, as is a server error, a timeout answer
 * or "too many requests". Any other answer is the server's decision about this message.
 */
export function sendFailure(error: unknown): AttemptFailure {
  if (isUnauthorized(error)) return { kind: "signedOut" };
  const { status } = callAnswer(error);
  if (status === undefined) return { kind: "retry", message: UNREACHABLE };
  if (status >= 500 || status === 408 || status === 429)
    return { kind: "retry", message: SERVER_FAILED };
  return {
    kind: "failed",
    message: errorMessage(error, "open-bot refused this message."),
    wholeChat: isGone(error),
  };
}

/** Sort an upload that didn't complete (`uploadWithRetries` has retried it already). */
export function uploadFailure(
  answer: Exclude<UploadAnswer, { kind: "complete" }>,
  name: string,
): AttemptFailure {
  if (answer.kind === "signedOut") return { kind: "signedOut" };
  if (answer.kind === "retry" || answer.retryLater === "server")
    return { kind: "retry", message: SERVER_FAILED };
  if (answer.retryLater === "unreachable") return { kind: "retry", message: UNREACHABLE };
  return { kind: "failed", message: `${name}: ${answer.message}`, wholeChat: false };
}

/** How long to wait after the `attempts`-th failure in a row: 2 s, doubling, at most a minute. */
export function backoff(attempts: number): number {
  return Math.min(2_000 * 2 ** Math.max(0, attempts - 1), 60_000);
}
