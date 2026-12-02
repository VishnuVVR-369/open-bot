import { createApiClient } from "@open-bot/api";
import { requestHeaders } from "./auth";
import { APP_URL } from "./config";
import { checked } from "./version-check";

/** The typed open-bot API, as you. */
export const api = createApiClient({
  appUrl: APP_URL,
  headers: requestHeaders,
  // The cookie goes in the header; letting fetch manage cookies too can send a stale one.
  fetch: checked((request: Request | string | URL, init?: RequestInit) => {
    const controller = new AbortController();
    const existing = init?.signal ?? (request instanceof Request ? request.signal : undefined);
    const abort = () => controller.abort();
    if (existing?.aborted) controller.abort();
    else existing?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(abort, 300_000);
    return fetch(request, { ...init, signal: controller.signal, credentials: "omit" }).finally(
      () => {
        clearTimeout(timeout);
        existing?.removeEventListener("abort", abort);
      },
    );
  }),
});
