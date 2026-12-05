import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clientMetadataFetch, isChatgptClientId, promptWithConsent } from "./oauth-provider";

afterEach(() => vi.unstubAllGlobals());

describe("isChatgptClientId", () => {
  it("allows ChatGPT's stable and callback-specific metadata documents", () => {
    expect(isChatgptClientId("https://chatgpt.com/oauth/client.json")).toBe(true);
    expect(isChatgptClientId("https://chatgpt.com/oauth/abc_DEF-123/client.json")).toBe(true);
  });

  it.each([
    // Other hosts, and hosts that only look like ChatGPT's.
    "https://evil.example/oauth/client.json",
    "https://chatgpt.com.evil.example/oauth/client.json",
    "https://evil.chatgpt.com/oauth/client.json",
    "https://openai.com/oauth/client.json",
    // ChatGPT's host, but not over HTTPS, or on another port, or with credentials.
    "http://chatgpt.com/oauth/client.json",
    "https://chatgpt.com:8443/oauth/client.json",
    "https://user@chatgpt.com/oauth/client.json",
    // The same document spelled another way: a client id is compared as a string, so only the
    // exact spelling ChatGPT uses passes.
    "https://ChatGPT.com/oauth/client.json",
    "https://CHATGPT.COM/oauth/client.json",
    "https://chatgpt.com:443/oauth/client.json",
    "https://chatgpt.com./oauth/client.json",
    // Any other document on chatgpt.com.
    "https://chatgpt.com/client.json",
    "https://chatgpt.com/oauth/jwks.json",
    "https://chatgpt.com/other/client.json",
    "https://chatgpt.com/oauth/a/b/client.json",
    "https://chatgpt.com/oauth/../client.json/x",
    "https://chatgpt.com/oauth/%2e%2e/client.json",
    "https://chatgpt.com/oauth/client.json/",
    `https://chatgpt.com/oauth/${"a".repeat(129)}/client.json`,
    // Extras a client metadata URL may not carry, or that make it another URL.
    "https://chatgpt.com/oauth/client.json?x=1",
    "https://chatgpt.com/oauth/client.json#x",
    // Not a URL at all.
    "chatgpt",
    "",
  ])("refuses %s", (clientId) => {
    expect(isChatgptClientId(clientId)).toBe(false);
  });
});

describe("clientMetadataFetch", () => {
  it("uses Better Auth's guarded transport when no stand-in is set", () => {
    expect(clientMetadataFetch(undefined)).toBe(fetchClientMetadataResource);
  });

  it("fetches ChatGPT's documents from the stand-in, without following redirects", async () => {
    const fetchSpy = vi.fn(async () => Response.json({ client_id: "x" }));
    vi.stubGlobal("fetch", fetchSpy);
    const fetchMetadata = clientMetadataFetch("http://127.0.0.1:4797");
    const signal = new AbortController().signal;
    await fetchMetadata("https://chatgpt.com/oauth/abc/client.json", {
      headers: { accept: "application/json" },
      signal,
    });
    expect(fetchSpy).toHaveBeenCalledWith("http://127.0.0.1:4797/oauth/abc/client.json", {
      headers: { accept: "application/json" },
      signal,
      redirect: "manual",
    });
  });

  it("leaves every other host to the guarded transport, even with a stand-in", async () => {
    const fetchSpy = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", fetchSpy);
    const fetchMetadata = clientMetadataFetch("http://127.0.0.1:4797");
    // The guarded transport refuses a private address before any request is made.
    await expect(fetchMetadata("https://127.0.0.1/oauth/client.json", {})).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("promptWithConsent", () => {
  it.each([
    [undefined, "consent"],
    ["", "consent"],
    ["consent", "consent"],
    // `none` would answer without a page; it goes, whatever comes with it.
    ["none", "consent"],
    ["none consent", "consent"],
    // Signing in again is still asked for, and still followed by the consent page.
    ["login", "login consent"],
    ["consent  login login", "login consent"],
    [["consent"], "consent"],
  ])("makes %j ask for consent: %j", (prompt, expected) => {
    expect(promptWithConsent(prompt)).toBe(expected);
  });
});
