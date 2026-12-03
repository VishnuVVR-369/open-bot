import { MOBILE_API_HEADER, MOBILE_API_VERSION } from "@open-bot/api";
import { DrizzleQueryError } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authed } from "./route";

const sessionOrNull = vi.hoisted(() => vi.fn(async () => ({ user: { id: "owner" } })));
vi.mock("./session", () => ({ sessionOrNull }));
vi.mock("./auth-config", () => ({ TRUSTED_ORIGINS: ["https://app.test"] }));
vi.mock("./worker", () => ({ WorkerError: class extends Error {} }));

/** A request from a page (`origin`), or from the phone, which sends none and says its number. */
function request(method: string, origin: string | null, version?: number): Request {
  return new Request("https://app.test/api/uploads/1", {
    method,
    headers: {
      host: "app.test",
      ...(origin ? { origin } : {}),
      ...(version === undefined ? {} : { [MOBILE_API_HEADER]: String(version) }),
    },
  });
}

describe("authed routes", () => {
  beforeEach(() => void sessionOrNull.mockClear());

  it("refuse a write from another site's page before running it", async () => {
    const handler = vi.fn(async () => new Response("done"));
    const response = await authed(handler)(request("PUT", "https://evil.test"));
    expect(response.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it("run writes from the app's pages and the phone, and reads from anywhere", async () => {
    const handler = vi.fn(async () => new Response("done"));
    const route = authed(handler);
    expect((await route(request("PUT", "https://app.test"))).status).toBe(200);
    expect((await route(request("PUT", null, MOBILE_API_VERSION))).status).toBe(200);
    expect((await route(request("GET", "https://evil.test"))).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it("refuse an Android build that wasn't made for this server, before the session", async () => {
    const handler = vi.fn(async () => new Response("done"));
    const route = authed(handler);
    for (const refused of [
      // An older build, reading or writing.
      request("PUT", null, MOBILE_API_VERSION - 1),
      request("GET", null, MOBILE_API_VERSION - 1),
      // A newer one, which this server is behind.
      request("GET", null, MOBILE_API_VERSION + 1),
      // A write from a build older than the check: no browser sent it, and it says no number.
      request("PUT", null),
    ]) {
      const response = await route(refused);
      expect(response.status).toBe(426);
      expect(response.headers.get(MOBILE_API_HEADER)).toBe(String(MOBILE_API_VERSION));
    }
    expect(sessionOrNull).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("leave the browser alone, which says no number", async () => {
    const handler = vi.fn(async () => new Response("done"));
    const route = authed(handler);
    expect((await route(request("PUT", "https://app.test"))).status).toBe(200);
    expect((await route(request("GET", null))).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("answer a failed query with the database's error, never its SQL or parameters", async () => {
    const sql = "select * from messages where text = $1";
    for (const [cause, error] of [
      [
        new Error("canceling statement due to statement timeout"),
        "canceling statement due to statement timeout",
      ],
      [undefined, "A database query failed."],
    ] as const) {
      const route = authed(async () => {
        throw new DrizzleQueryError(sql, ["a private phrase"], cause);
      });
      const response = await route(request("GET", null));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error });
    }
  });
});
