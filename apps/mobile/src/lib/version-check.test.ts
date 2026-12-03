import { createApiClient, MOBILE_API_HEADER, MOBILE_API_VERSION } from "@open-bot/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorMessage, isRetryable, isUnauthorized } from "./errors";
import { createLiveStream } from "./live-stream";

type VersionCheck = typeof import("./version-check");

/** The state is the module's own, as in the app: each test starts a fresh one. */
let check: VersionCheck;
beforeEach(async () => {
  vi.resetModules();
  check = await import("./version-check");
});

const SERVER_AHEAD = MOBILE_API_VERSION + 1;
/** The server's refusal of a build: its status, with the number the server runs. */
const refusal = (server = SERVER_AHEAD) =>
  new Response(JSON.stringify({ error: "refused" }), {
    status: 426,
    headers: { [MOBILE_API_HEADER]: String(server), "content-type": "application/json" },
  });
const ok = () => new Response(JSON.stringify({ version: MOBILE_API_VERSION }), { status: 200 });

/** A server that answers what the test says next, and counts what reached it. */
function server(...answers: (() => Response | Promise<Response>)[]) {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    return answer();
  };
  return { calls, fetch };
}

describe("an answer that refuses this build", () => {
  it("is kept, and ends the request with the one error that says which side to update", async () => {
    const { fetch } = server(refusal);
    const error = await check
      .checked(fetch)("/api/rpc/home/get")
      .catch((thrown) => thrown);
    expect(check.isVersionMismatch(error)).toBe(true);
    expect(check.versionMismatch()).toEqual({ app: MOBILE_API_VERSION, server: SERVER_AHEAD });
    expect(errorMessage(error)).toBe(
      "This build is older than your open-bot server. Install the latest build.",
    );
    // Not worth another try, and not a lost session: it must never sign you out.
    expect(isRetryable(error)).toBe(false);
    expect(isUnauthorized(error)).toBe(false);
  });

  it("tells a server that is behind from a build that is", async () => {
    const { fetch } = server(() => refusal(MOBILE_API_VERSION - 1));
    const error = await check
      .checked(fetch)("/api/stream")
      .catch((thrown) => thrown);
    expect(check.versionMismatch()).toEqual({
      app: MOBILE_API_VERSION,
      server: MOBILE_API_VERSION - 1,
    });
    expect(errorMessage(error)).toMatch(/newer than your open-bot server/);
  });

  it("tells whoever listens at once, before the refused request's caller hears of it", async () => {
    const order: string[] = [];
    check.subscribeVersionMismatch(() =>
      order.push(`listener:${Boolean(check.versionMismatch())}`),
    );
    await check
      .checked(server(refusal).fetch)("/api/rpc/chats/send")
      .catch(() => order.push("caller"));
    expect(order).toEqual(["listener:true", "caller"]);
  });

  it("comes through the real API client as that error, not as a malformed answer", async () => {
    const { fetch, calls } = server(refusal);
    const api = createApiClient({
      appUrl: "https://open-bot.test",
      fetch: check.checked((request: Request | string | URL) =>
        fetch(request instanceof Request ? request.url : String(request)),
      ),
    });
    const error = await api.teammates.list().catch((thrown: unknown) => thrown);
    expect(check.isVersionMismatch(error)).toBe(true);
    expect(calls).toEqual(["https://open-bot.test/api/rpc/teammates/list"]);
  });
});

describe("while the server refuses this build", () => {
  it("sends nothing more: every request ends on the phone, however many are tried", async () => {
    const { fetch, calls } = server(refusal);
    const send = check.checked(fetch);
    await send("/api/rpc/home/get").catch(() => {});
    expect(calls).toHaveLength(1);
    for (const url of ["/api/rpc/chats/list", "/api/stream", "/api/files/download", "/api/auth"]) {
      const error = await send(url).catch((thrown) => thrown);
      expect(check.isVersionMismatch(error)).toBe(true);
    }
    // Another fetch of the app's, wrapped on its own, is held back by the same state.
    await expect(check.checked(fetch)("/api/desktop/token")).rejects.toSatisfy(
      check.isVersionMismatch,
    );
    expect(() => check.refuseWhileMismatched()).toThrow();
    expect(calls).toHaveLength(1);
  });

  it("keeps the stream from reconnecting to the server, however long it backs off", async () => {
    vi.useFakeTimers();
    try {
      const { fetch, calls } = server(refusal);
      const stream = createLiveStream({
        appUrl: "https://open-bot.test",
        headers: async () => ({}),
        fetch: check.checked((url: string) => fetch(url)),
        onReady: () => {},
        onApp: () => {},
        onRun: () => {},
        onConnected: () => {},
        onUnauthorized: () => expect.unreachable("a refused build is not a lost session"),
      });
      stream.watch(null);
      await vi.advanceTimersByTimeAsync(120_000);
      stream.close();
      expect(calls).toHaveLength(1);
      expect(check.versionMismatch()).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("anything that isn't the server's refusal", () => {
  it("never looks like one: offline, a failing server, a lost session, a missing page", async () => {
    const answers: (() => Response | Promise<Response>)[] = [
      () => Promise.reject(new TypeError("Network request failed")),
      () => Promise.reject(new Error("fetch failed: timeout")),
      () => new Response("down", { status: 500 }),
      () => new Response("bad gateway", { status: 502 }),
      () => new Response("starting", { status: 503 }),
      () => new Response(JSON.stringify({ error: "Sign in first." }), { status: 401 }),
      () => new Response("Not found", { status: 404 }),
      // Something else answering 426, without the server's number.
      () => new Response("upgrade", { status: 426 }),
      // The server's number on an answer that isn't a refusal.
      () => new Response("down", { status: 500, headers: { [MOBILE_API_HEADER]: "99" } }),
      // A server on this build's own number has nothing to refuse it for.
      () => refusal(MOBILE_API_VERSION),
    ];
    for (const answer of answers) {
      const { fetch } = server(answer);
      await check
        .checked(fetch)("/api/rpc/home/get")
        .catch(() => {});
      expect(check.versionMismatch()).toBeNull();
    }
    // The answer itself is handed on untouched, for its caller to read.
    const passed = await check.checked(server(() => new Response("x", { status: 401 })).fetch)("/");
    expect(passed.status).toBe(401);
  });

  it("reads a native transfer's headers whatever case they come in", () => {
    expect(check.headerValue({ "X-OpenBot-Mobile-Api": "7" }, MOBILE_API_HEADER)).toBe("7");
    expect(check.headerValue({ "content-type": "x" }, MOBILE_API_HEADER)).toBeNull();
    expect(check.headerValue(undefined, MOBILE_API_HEADER)).toBeNull();
    expect(() => check.noteAnswer(500, "9")).not.toThrow();
    expect(() => check.noteAnswer(426, String(SERVER_AHEAD))).toThrow();
    expect(check.versionMismatch()).toEqual({ app: MOBILE_API_VERSION, server: SERVER_AHEAD });
  });
});

describe("asking again", () => {
  /** Refused once through the app's fetch, so the state is set. */
  async function refuse() {
    await check
      .checked(server(refusal).fetch)("/api/rpc/home/get")
      .catch(() => {});
    expect(check.versionMismatch()).not.toBeNull();
  }

  it("asks nothing while the server takes this build", async () => {
    const { fetch, calls } = server(ok);
    expect(await check.checkVersionAgain(() => fetch("/api/mobile/version"))).toBe("matched");
    expect(calls).toEqual([]);
  });

  it("lets the app run again once the server answers that the two match", async () => {
    await refuse();
    const changes: boolean[] = [];
    check.subscribeVersionMismatch(() => changes.push(Boolean(check.versionMismatch())));
    const { fetch, calls } = server(ok);
    expect(await check.checkVersionAgain(() => fetch("/api/mobile/version"))).toBe("matched");
    expect(calls).toEqual(["/api/mobile/version"]);
    expect(check.versionMismatch()).toBeNull();
    expect(changes).toEqual([false]);
    // Requests leave the phone again.
    const again = server(ok);
    await check.checked(again.fetch)("/api/rpc/home/get");
    expect(again.calls).toHaveLength(1);
  });

  it("stays as it was when the server still refuses, with the number it runs now", async () => {
    await refuse();
    const { fetch } = server(() => refusal(SERVER_AHEAD + 1));
    expect(await check.checkVersionAgain(() => fetch("/api/mobile/version"))).toBe("mismatched");
    expect(check.versionMismatch()).toEqual({ app: MOBILE_API_VERSION, server: SERVER_AHEAD + 1 });
  });

  it("changes nothing without a real answer: offline, or a server that is failing", async () => {
    await refuse();
    const before = check.versionMismatch();
    for (const answer of [
      () => Promise.reject(new TypeError("Network request failed")),
      () => new Response("bad gateway", { status: 502 }),
      () => new Response("Not found", { status: 404 }),
    ]) {
      const { fetch } = server(answer);
      expect(await check.checkVersionAgain(() => fetch("/api/mobile/version"))).toBe("unreachable");
      expect(check.versionMismatch()).toBe(before);
    }
  });

  it("asks once however often it's asked before the answer comes", async () => {
    await refuse();
    let answer!: (response: Response) => void;
    const { fetch, calls } = server(() => new Promise<Response>((resolve) => (answer = resolve)));
    const ask = () => fetch("/api/mobile/version");
    const asked = [check.checkVersionAgain(ask), check.checkVersionAgain(ask)];
    await Promise.resolve();
    void check.checkVersionAgain(ask);
    expect(calls).toHaveLength(1);
    answer(ok());
    expect(await Promise.all(asked)).toEqual(["matched", "matched"]);
    expect(calls).toHaveLength(1);
  });
});
