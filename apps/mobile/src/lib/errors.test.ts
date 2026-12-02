import { createApiClient } from "@open-bot/api";
import { describe, expect, it } from "vitest";
import { vaultCreateAfter, type VaultCreate } from "@open-bot/domain";
import {
  callAnswer,
  errorMessage,
  FileError,
  isGone,
  isNotFound,
  isRetryable,
  isStateConflict,
  isUnauthorized,
} from "./errors";
import { VersionMismatchError } from "./version-check";

/** What the real client throws when the server answers with `response`. */
async function failure(response: () => Response): Promise<unknown> {
  const api = createApiClient({ appUrl: "https://open-bot.test", fetch: async () => response() });
  return api.teammates.list().then(
    () => expect.unreachable("the call should fail"),
    (error: unknown) => error,
  );
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("call errors", () => {
  it("has no words of its own for a procedure the server doesn't have", async () => {
    const error = await failure(
      () => new Response("<!DOCTYPE html><html></html>", { status: 404 }),
    );
    // A build the server refuses is told so before this (`version-check.ts`); here the two
    // agreed on their number, so there is nothing to say but that it failed.
    expect(errorMessage(error)).toBe("Something went wrong.");
    expect(errorMessage(error, "Couldn't load it.")).toBe("Couldn't load it.");
    expect(isRetryable(error)).toBe(false);
    // Not the chat that's missing: the whole procedure.
    expect(isGone(error)).toBe(false);
  });

  it("words a build the server refuses once, and never tries it again", () => {
    const older = new VersionMismatchError({ app: 3, server: 4 });
    expect(errorMessage(older)).toBe(
      "This build is older than your open-bot server. Install the latest build.",
    );
    const newer = new VersionMismatchError({ app: 5, server: 4 });
    expect(errorMessage(newer)).toBe(
      "This build is newer than your open-bot server. Deploy the latest version.",
    );
    for (const error of [older, newer]) {
      expect(isRetryable(error)).toBe(false);
      // Not a lost session, and nothing you opened is gone: it must not sign you out.
      expect(isUnauthorized(error)).toBe(false);
      expect(isGone(error)).toBe(false);
      expect(isNotFound(error)).toBe(false);
    }
  });

  it("uses the server's words for its own errors, and doesn't retry them", async () => {
    const error = await failure(() =>
      json(404, {
        json: {
          defined: true,
          code: "NOT_FOUND",
          status: 404,
          message: "That chat no longer exists.",
        },
      }),
    );
    expect(errorMessage(error)).toBe("That chat no longer exists.");
    expect(isRetryable(error)).toBe(false);
    expect(isGone(error)).toBe(true);
    expect(isNotFound(error)).toBe(true);
  });

  it("reads a link whose id was turned down as not found, not as worth retrying", async () => {
    const error = await failure(() =>
      json(400, {
        json: {
          defined: false,
          code: "BAD_REQUEST",
          status: 400,
          message: "Input validation failed",
        },
      }),
    );
    expect(isNotFound(error)).toBe(true);
    expect(isRetryable(error)).toBe(false);
    const offline = new TypeError("Network request failed");
    expect(isNotFound(offline)).toBe(false);
  });

  it("spots a lost session", async () => {
    const error = await failure(() =>
      json(401, {
        json: { defined: false, code: "UNAUTHORIZED", status: 401, message: "Sign in." },
      }),
    );
    expect(isUnauthorized(error)).toBe(true);
    expect(isRetryable(error)).toBe(false);
  });

  it("spots a change made since you loaded it, which sending again won't fix", async () => {
    const error = await failure(() =>
      json(409, {
        json: {
          defined: true,
          code: "STATE_CONFLICT",
          status: 409,
          message: "This memory changed. Reload it before saving.",
        },
      }),
    );
    expect(isStateConflict(error)).toBe(true);
    expect(isRetryable(error)).toBe(false);
    expect(isStateConflict(new TypeError("Network request failed"))).toBe(false);
  });

  it("retries when the server or the connection failed", async () => {
    const error = await failure(() => new Response("Bad gateway", { status: 502 }));
    expect(isRetryable(error)).toBe(true);
    expect(errorMessage(error)).toMatch(/isn't answering right now/);

    const offline = new TypeError("Network request failed");
    expect(isRetryable(offline)).toBe(true);
    expect(errorMessage(offline)).toMatch(/Couldn't reach open-bot/);
  });

  it("says it couldn't reach open-bot when Expo's fetch lost the connection", async () => {
    // The phone's global fetch is Expo's: a dropped connection rejects with its FetchError, not
    // a TypeError, and the client passes it through.
    class FetchError extends Error {}
    const dropped = new FetchError(
      "fetch failed: java.io.IOException: unexpected end of stream on http://localhost:3000/...",
    );
    const api = createApiClient({
      appUrl: "https://open-bot.test",
      fetch: () => Promise.reject(dropped),
    });
    const error = await api.teammates.list().then(
      () => expect.unreachable("the call should fail"),
      (thrown: unknown) => thrown,
    );
    expect(errorMessage(error)).toBe("Couldn't reach open-bot. Check your connection.");
    expect(isRetryable(error)).toBe(true);
    expect(errorMessage(new Error("fetched the wrong thing"))).toBe("Something went wrong.");
  });
});

describe("what a failed call answered", () => {
  const sent: VaultCreate = {
    id: "id-1",
    kind: "login",
    name: "GitHub",
    domain: "github.com",
    teammateIds: null,
    secret: { username: "octo" },
  };

  // A lost create, then Try again was signed out: the item had to keep its id.
  it("reads the real client's failures so a lost item keeps its id until the server says", async () => {
    const signedOut = await failure(() =>
      json(401, {
        json: { defined: false, code: "UNAUTHORIZED", status: 401, message: "Sign in." },
      }),
    );
    expect(callAnswer(signedOut)).toEqual({ status: 401, code: "UNAUTHORIZED" });
    expect(vaultCreateAfter(sent, sent, callAnswer(signedOut))).toBe(sent);

    const updating = await failure(() =>
      json(503, {
        json: { defined: false, code: "SERVICE_UNAVAILABLE", status: 503, message: "Updating." },
      }),
    );
    expect(vaultCreateAfter(null, sent, callAnswer(updating))).toBe(sent);

    const offline = new TypeError("Network request failed");
    expect(callAnswer(offline)).toEqual({});
    expect(vaultCreateAfter(null, sent, callAnswer(offline))).toBe(sent);

    const reused = await failure(() =>
      json(409, { json: { defined: true, code: "CONFLICT", status: 409, message: "Used." } }),
    );
    expect(vaultCreateAfter(sent, sent, callAnswer(reused))).toBeNull();
  });
});

describe("file errors", () => {
  it("says why a file couldn't be opened, and doesn't ask again for a missing one", () => {
    const missing = new FileError(404, "That file isn't there anymore.");
    expect(errorMessage(missing)).toBe("That file isn't there anymore.");
    expect(isRetryable(missing)).toBe(false);
  });

  it("spots a lost session, and retries when the server failed", () => {
    expect(isUnauthorized(new FileError(401, "Sign in first."))).toBe(true);
    const failed = new FileError(503, "The worker isn't running.");
    expect(isRetryable(failed)).toBe(true);
    expect(errorMessage(failed)).toBe("Something went wrong.");
  });
});
