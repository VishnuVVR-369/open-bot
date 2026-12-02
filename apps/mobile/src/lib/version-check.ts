import {
  MOBILE_API_HEADER,
  MOBILE_API_REFUSED,
  mobileApiMismatchWords,
  readMobileApiRefusal,
  type MobileApiMismatch,
} from "@open-bot/api";

/**
 * Whether the server takes this build. The server refuses a build that wasn't made for it
 * (`MOBILE_API_VERSION` in `@open-bot/api`), and from the first such answer the app holds one
 * state, here: the update screen shows in place of the app, and nothing else is asked of the
 * server until you come back to the app, when one request asks whether the two now match.
 *
 * Kept in memory only. A newly installed build starts without it, and nothing but the server's
 * own refusal sets it, so being offline, a failing server or a lost session never can.
 * Platform-free, so it's tested in Node; `use-version-check.ts` has the app's side.
 */

let mismatch: MobileApiMismatch | null = null;
const listeners = new Set<() => void>();

/** The server's refusal of this build, or null while it takes it. */
export const versionMismatch = (): MobileApiMismatch | null => mismatch;

/** Calls `listener` at once, before the refused request's caller hears of it, on every change. */
export function subscribeVersionMismatch(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function set(next: MobileApiMismatch | null) {
  if (next?.app === mismatch?.app && next?.server === mismatch?.server) return;
  mismatch = next;
  for (const listener of [...listeners]) listener();
}

/**
 * What a request ends in when the server refused this build, or would: shaped like the API's own
 * errors, so its words show wherever a failure shows and it is never tried again.
 */
export class VersionMismatchError extends Error {
  readonly code = "MOBILE_API_VERSION_MISMATCH";
  readonly status = MOBILE_API_REFUSED;
  readonly defined = true;
  constructor(readonly mismatch: MobileApiMismatch) {
    super(mobileApiMismatchWords(mismatch).short);
  }
}

export const isVersionMismatch = (error: unknown): error is VersionMismatchError =>
  error instanceof VersionMismatchError;

/** Before a request leaves the phone: one to a server that refuses this build never does. */
export function refuseWhileMismatched(): void {
  if (mismatch) throw new VersionMismatchError(mismatch);
}

/** A header's value, whatever case a native transfer reports its name in. */
export function headerValue(
  headers: Readonly<Record<string, string>> | null | undefined,
  name: string,
): string | null {
  for (const [key, value] of Object.entries(headers ?? {}))
    if (key.toLowerCase() === name) return value;
  return null;
}

/** After an answer: the server's refusal of this build is kept, and ends the request. */
export function noteAnswer(status: number, serverVersion: string | null | undefined): void {
  const refusal = readMobileApiRefusal(status, serverVersion);
  if (!refusal) return;
  set(refusal);
  throw new VersionMismatchError(refusal);
}

interface Answer {
  status: number;
  headers: { get(name: string): string | null };
}

/**
 * Wraps a fetch so every request the app makes passes the check: none leaves while the server
 * refuses this build, and an answer that is that refusal is kept. Each of the app's fetches (the
 * API, sign-in, the stream, files) is wrapped once, where it is made.
 */
export function checked<Args extends unknown[], Result extends Answer>(
  send: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
  return async (...args) => {
    refuseWhileMismatched();
    const answer = await send(...args);
    noteAnswer(answer.status, answer.headers.get(MOBILE_API_HEADER));
    return answer;
  };
}

/** How asking again went: the two match now, still don't, or no answer came. */
export type CheckOutcome = "matched" | "mismatched" | "unreachable";

let asking: Promise<CheckOutcome> | null = null;

/**
 * Asks the server once whether it takes this build now (`GET /api/mobile/version`, sent by
 * `ask`). Only a real answer changes anything: a success lets the app run again, a refusal keeps
 * the screen (with the server's number as it is now), and no answer or a failing server leaves
 * everything as it was. Asking while an answer is still on its way waits for that one.
 */
export function checkVersionAgain(ask: () => Promise<Answer>): Promise<CheckOutcome> {
  if (!mismatch) return Promise.resolve("matched");
  asking ??= (async (): Promise<CheckOutcome> => {
    try {
      const answer = await ask();
      const refusal = readMobileApiRefusal(answer.status, answer.headers.get(MOBILE_API_HEADER));
      if (refusal) {
        set(refusal);
        return "mismatched";
      }
      if (answer.status < 200 || answer.status >= 300) return "unreachable";
      set(null);
      return "matched";
    } catch {
      return "unreachable";
    } finally {
      asking = null;
    }
  })();
  return asking;
}
