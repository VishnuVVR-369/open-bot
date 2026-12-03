import { MOBILE_API_HEADER, MOBILE_API_VERSION } from "@open-bot/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const handled = vi.hoisted(() => [] as string[]);
// Better Auth itself is not under test: what matters is whether a request reaches it.
vi.mock("@/lib/server/auth", () => ({
  auth: {
    handler: async (request: Request) => {
      handled.push(`${request.method} ${new URL(request.url).pathname}`);
      return Response.json({ ok: true });
    },
  },
}));
vi.mock("@/lib/server/auth-config", () => ({ TRUSTED_ORIGINS: ["https://app.test"] }));

function request(method: "GET" | "POST", headers: Record<string, string>): Request {
  const path = method === "GET" ? "get-session" : "sign-in/email";
  return new Request(`https://app.test/api/auth/${path}`, {
    method,
    headers: { host: "app.test", ...headers },
  });
}
const phone = (version: number) => ({
  [MOBILE_API_HEADER]: String(version),
  // The Expo client says where it is from here, never in `Origin`.
  "expo-origin": "openbot://",
});

describe("sign-in and the session", () => {
  beforeEach(() => {
    handled.length = 0;
  });

  it("refuses an Android build that wasn't made for this server, before Better Auth runs", async () => {
    for (const refused of [
      await GET(request("GET", phone(MOBILE_API_VERSION - 1))),
      await POST(request("POST", phone(MOBILE_API_VERSION - 1))),
      await GET(request("GET", phone(MOBILE_API_VERSION + 1))),
      // A build older than the check signing in: no browser sent it, and it says no number.
      await POST(request("POST", { "expo-origin": "openbot://" })),
    ]) {
      expect(refused.status).toBe(426);
      expect(refused.headers.get(MOBILE_API_HEADER)).toBe(String(MOBILE_API_VERSION));
    }
    expect(handled).toEqual([]);
  });

  it("hands a build with this server's number, and the browser, to Better Auth", async () => {
    expect((await GET(request("GET", phone(MOBILE_API_VERSION)))).status).toBe(200);
    expect((await POST(request("POST", phone(MOBILE_API_VERSION)))).status).toBe(200);
    // The browser: a read says no number, and a write carries its Origin.
    expect((await GET(request("GET", {}))).status).toBe(200);
    expect((await POST(request("POST", { origin: "https://app.test" }))).status).toBe(200);
    expect(handled).toEqual([
      "GET /api/auth/get-session",
      "POST /api/auth/sign-in/email",
      "GET /api/auth/get-session",
      "POST /api/auth/sign-in/email",
    ]);
  });
});
