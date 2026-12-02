import { MOBILE_API_HEADER, MOBILE_API_VERSION } from "@open-bot/api";
import { describe, expect, it, vi } from "vitest";
import { GET } from "./route";

vi.mock("@/lib/server/auth-config", () => ({ TRUSTED_ORIGINS: ["https://app.test"] }));

const ask = (version?: number) =>
  GET(
    new Request("https://app.test/api/mobile/version", {
      headers: version === undefined ? {} : { [MOBILE_API_HEADER]: String(version) },
    }),
  );

describe("the route a refused build asks again", () => {
  it("answers a build made for this server, without a session", async () => {
    const response = ask(MOBILE_API_VERSION);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: MOBILE_API_VERSION });
  });

  it("refuses any other build, and one that says no number, with the server's number", () => {
    for (const version of [MOBILE_API_VERSION - 1, MOBILE_API_VERSION + 1, undefined]) {
      const response = ask(version);
      expect(response.status).toBe(426);
      expect(response.headers.get(MOBILE_API_HEADER)).toBe(String(MOBILE_API_VERSION));
    }
  });
});
