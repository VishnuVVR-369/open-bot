import { MOBILE_API_HEADER, MOBILE_API_VERSION } from "@open-bot/api";
import { describe, expect, it, vi } from "vitest";
import { mobileVersionRefusal } from "./mobile-version";

vi.mock("./auth-config", () => ({ TRUSTED_ORIGINS: ["https://app.test"] }));

function request(
  method: string,
  { version, origin }: { version?: number | string; origin?: string } = {},
): Request {
  return new Request("https://app.test/api/rpc/chats/list", {
    method,
    headers: {
      host: "app.test",
      ...(version === undefined ? {} : { [MOBILE_API_HEADER]: String(version) }),
      ...(origin ? { origin } : {}),
    },
  });
}

/** The refusal an Android build is told apart by: its status, and the server's number. */
async function expectRefusal(response: Response | null, words: RegExp) {
  expect(response?.status).toBe(426);
  expect(response?.headers.get(MOBILE_API_HEADER)).toBe(String(MOBILE_API_VERSION));
  expect(response?.headers.get("cache-control")).toBe("no-store");
  expect(((await response?.json()) as { error: string }).error).toMatch(words);
}

describe("the check that an Android build was made for this server", () => {
  it("lets a build with this server's number through, reads and writes", () => {
    expect(mobileVersionRefusal(request("POST", { version: MOBILE_API_VERSION }))).toBeNull();
    expect(mobileVersionRefusal(request("GET", { version: MOBILE_API_VERSION }))).toBeNull();
    expect(mobileVersionRefusal(request("PUT", { version: MOBILE_API_VERSION }))).toBeNull();
  });

  it("refuses an older build, on a read as on a write", async () => {
    for (const method of ["POST", "GET", "PUT"])
      await expectRefusal(
        mobileVersionRefusal(request(method, { version: MOBILE_API_VERSION - 1 })),
        /older than your open-bot server\. Install the latest build/,
      );
  });

  it("refuses a newer build, which this server is behind", async () => {
    await expectRefusal(
      mobileVersionRefusal(request("POST", { version: MOBILE_API_VERSION + 1 })),
      /newer than your open-bot server\. Deploy the latest version/,
    );
  });

  it("refuses a write that says no number and that no browser sent", async () => {
    for (const method of ["POST", "PUT", "DELETE"])
      await expectRefusal(mobileVersionRefusal(request(method)), /older than your open-bot server/);
    // A number that isn't one says none.
    await expectRefusal(
      mobileVersionRefusal(request("POST", { version: "latest" })),
      /older than your open-bot server/,
    );
  });

  it("leaves the browser alone: its writes carry an Origin, and its reads say no number", () => {
    expect(mobileVersionRefusal(request("POST", { origin: "https://app.test" }))).toBeNull();
    expect(mobileVersionRefusal(request("PUT", { origin: "https://app.test" }))).toBeNull();
    expect(mobileVersionRefusal(request("GET"))).toBeNull();
    expect(mobileVersionRefusal(request("HEAD"))).toBeNull();
  });

  it("refuses any request without this server's number on a route only the phone calls", async () => {
    await expectRefusal(mobileVersionRefusal(request("GET"), true), /older than/);
    await expectRefusal(
      mobileVersionRefusal(request("GET", { origin: "https://app.test" }), true),
      /older than/,
    );
    expect(mobileVersionRefusal(request("GET", { version: MOBILE_API_VERSION }), true)).toBeNull();
  });
});
