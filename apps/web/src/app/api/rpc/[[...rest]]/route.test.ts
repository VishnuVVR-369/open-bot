import { MOBILE_API_HEADER, MOBILE_API_VERSION } from "@open-bot/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
// Imported once while the file loads, not in each test: the first import compiles the whole API
// (contract, router, oRPC), which under a full parallel run took longer than a test's timeout.
// vi.mock is hoisted above it, so the route gets the mocks below.
import { GET, POST } from "./route";

const archived = vi.hoisted(() => [] as string[]);

// The real contract and RPC handler, with one write that records what it was asked to do.
vi.mock("@/lib/server/api/router", async () => {
  const { contract } = await import("@open-bot/api");
  const { implement } = await import("@orpc/server");
  const os = implement(contract);
  return {
    router: {
      chats: {
        archive: os.chats.archive.handler(({ input }) => {
          archived.push(input.chatId);
          return { ok: true as const };
        }),
      },
    },
  };
});
vi.mock("@/lib/server/auth-config", () => ({ TRUSTED_ORIGINS: ["https://app.test"] }));

const chatId = "39559277-e46c-466a-89c7-23864aa758a7";
const url = "https://app.test/api/rpc/chats/archive";

/** A write from a page (`origin`), or from the phone, which sends none and says its number. */
function post(origin: string | null, version?: number): Request {
  return new Request(url, {
    method: "POST",
    headers: {
      host: "app.test",
      "content-type": "application/json",
      ...(origin ? { origin } : {}),
      ...(version === undefined ? {} : { [MOBILE_API_HEADER]: String(version) }),
    },
    body: JSON.stringify({ json: { chatId } }),
  });
}

describe("the API route", () => {
  beforeEach(() => {
    archived.length = 0;
  });

  it("never runs a write for a GET, which any site can send with your cookies", async () => {
    const data = encodeURIComponent(JSON.stringify({ json: { chatId } }));
    const response = await GET(
      new Request(`${url}?data=${data}`, { headers: { host: "app.test" } }),
    );
    expect(response.status).toBe(405);
    expect(archived).toEqual([]);
  });

  it("refuses a write sent from another site's page", async () => {
    const response = await POST(post("https://evil.test"));
    expect(response.status).toBe(403);
    expect(archived).toEqual([]);
  });

  it("runs writes from the app's own pages and from the phone, which sends no Origin", async () => {
    expect((await POST(post("https://app.test"))).status).toBe(200);
    expect((await POST(post(null, MOBILE_API_VERSION))).status).toBe(200);
    expect(archived).toEqual([chatId, chatId]);
  });

  it("refuses an Android build that wasn't made for this server, before running anything", async () => {
    for (const [refused, words] of [
      // Older than the server, and newer than it.
      [post(null, MOBILE_API_VERSION - 1), /older than your open-bot server/],
      [post(null, MOBILE_API_VERSION + 1), /newer than your open-bot server/],
      // No number and no Origin: a build older than the check itself, or a browser whose Origin
      // something removed. The same refusal, in words that take it for neither.
      [post(null), /^open-bot can't tell what sent this request\./],
    ] as const) {
      const response = await POST(refused);
      expect(response.status).toBe(426);
      // The refusal the phone knows: this status, with the number the server runs.
      expect(response.headers.get(MOBILE_API_HEADER)).toBe(String(MOBILE_API_VERSION));
      expect(((await response.json()) as { error: string }).error).toMatch(words);
    }
    expect(archived).toEqual([]);
  });

  it("leaves the browser alone: a page's write says no number and still runs", async () => {
    expect((await POST(post("https://app.test"))).status).toBe(200);
    expect(archived).toEqual([chatId]);
  });

  it("refuses a body over 8 MB without holding it, said or streamed", async () => {
    const limit = 8 * 1024 * 1024;
    const said = new Request(url, {
      method: "POST",
      headers: {
        host: "app.test",
        "content-type": "application/json",
        "content-length": String(limit + 1),
        [MOBILE_API_HEADER]: String(MOBILE_API_VERSION),
      },
      body: "{}",
    });
    expect((await POST(said)).status).toBe(413);

    let sent = 0;
    const streamed = new Request(url, {
      method: "POST",
      headers: {
        host: "app.test",
        "content-type": "application/json",
        [MOBILE_API_HEADER]: String(MOBILE_API_VERSION),
      },
      body: new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent > 4 * limit) return controller.close();
          sent += 1024 * 1024;
          controller.enqueue(new Uint8Array(1024 * 1024).fill(32));
        },
      }),
      // @ts-expect-error Node needs it for a streamed body.
      duplex: "half",
    });
    expect((await POST(streamed)).status).toBe(413);
    expect(sent).toBeLessThan(2 * limit);
    expect(archived).toEqual([]);
  });
});
