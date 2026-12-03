import { describe, expect, it } from "vitest";
import {
  MOBILE_API_HEADER,
  MOBILE_API_VERSION,
  mobileApiBehind,
  mobileApiHeaders,
  mobileApiMismatch,
  mobileApiMismatchWords,
  parseMobileApiVersion,
  readMobileApiRefusal,
} from "./version";

describe("the phone API's number", () => {
  it("is a positive integer the phone sends as one header", () => {
    expect(Number.isInteger(MOBILE_API_VERSION) && MOBILE_API_VERSION > 0).toBe(true);
    expect(mobileApiHeaders()).toEqual({ [MOBILE_API_HEADER]: String(MOBILE_API_VERSION) });
    expect(mobileApiHeaders(7)).toEqual({ [MOBILE_API_HEADER]: "7" });
  });

  it("reads only a whole number as a number", () => {
    expect(parseMobileApiVersion("12")).toBe(12);
    expect(parseMobileApiVersion("0")).toBe(0);
    for (const value of [null, undefined, "", "-1", "1.5", "01", "2a", " 2", "1e3"])
      expect(parseMobileApiVersion(value)).toBeNull();
  });
});

describe("the server's side", () => {
  it("lets its own number through", () => {
    expect(mobileApiMismatch("4", 4)).toBeNull();
    expect(mobileApiMismatch(String(MOBILE_API_VERSION))).toBeNull();
  });

  it("refuses an older build, a newer one, and one that says no number", () => {
    expect(mobileApiMismatch("3", 4)).toEqual({ app: 3, server: 4 });
    expect(mobileApiMismatch("5", 4)).toEqual({ app: 5, server: 4 });
    expect(mobileApiMismatch(null, 4)).toEqual({ app: null, server: 4 });
    expect(mobileApiMismatch("latest", 4)).toEqual({ app: null, server: 4 });
  });
});

describe("the phone's side", () => {
  it("takes only the refusal's status with the server's number for a mismatch", () => {
    expect(readMobileApiRefusal(426, "4", 3)).toEqual({ app: 3, server: 4 });
    expect(readMobileApiRefusal(426, "2", 3)).toEqual({ app: 3, server: 2 });
    // Something else answered 426, or the number came with another answer.
    expect(readMobileApiRefusal(426, null, 3)).toBeNull();
    expect(readMobileApiRefusal(426, "soon", 3)).toBeNull();
    for (const status of [200, 401, 404, 500, 502, 503]) {
      expect(readMobileApiRefusal(status, "4", 3)).toBeNull();
    }
    // A server that runs this build's number has nothing to refuse it for.
    expect(readMobileApiRefusal(426, "3", 3)).toBeNull();
  });
});

describe("the words for a mismatch", () => {
  it("say to update the app when the build is older, or said no number", () => {
    for (const mismatch of [
      { app: 3, server: 4 },
      { app: null, server: 4 },
    ]) {
      expect(mobileApiBehind(mismatch)).toBe("app");
      expect(mobileApiMismatchWords(mismatch).title).toBe("Update the app");
      expect(mobileApiMismatchWords(mismatch).body).toMatch(/older than your open-bot server/);
      expect(mobileApiMismatchWords(mismatch).short).toMatch(/Install the latest build/);
    }
    expect(mobileApiMismatchWords({ app: 3, server: 4 }).detail).toBe("App 3 · Server 4");
    expect(mobileApiMismatchWords({ app: null, server: 4 }).detail).toBe(
      "App without a number · Server 4",
    );
  });

  it("say the server is behind when the build is newer", () => {
    const mismatch = { app: 5, server: 4 };
    expect(mobileApiBehind(mismatch)).toBe("server");
    const words = mobileApiMismatchWords(mismatch);
    expect(words.title).toBe("The server is behind");
    expect(words.body).toMatch(/newer than your open-bot server/);
    expect(words.short).toMatch(/Deploy the latest version/);
    expect(words.detail).toBe("App 5 · Server 4");
  });
});
