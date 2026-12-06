import { describe, expect, it } from "vitest";
import { CHATGPT_EVENTS, chatgptEventFor, notificationPath } from "./events";
import {
  callbackUrlProblem,
  canonicalJson,
  decodeCursor,
  encodeCursor,
  START_CURSOR,
  webhookSecretBytes,
} from "./subscriptions";

const secret = (bytes: number) => `whsec_${btoa(String.fromCharCode(...new Array(bytes).fill(7)))}`;

describe("callbackUrlProblem", () => {
  it("takes ChatGPT's own callbacks", () => {
    expect(
      callbackUrlProblem("https://connectors.api.openai.com/webhook/mcp-events/abc?x=1"),
    ).toBeNull();
    expect(callbackUrlProblem("https://connectors.api.openai.com:443/webhook")).toBeNull();
  });

  it.each([
    "not a url",
    "http://connectors.api.openai.com/webhook",
    "https://connectors.api.openai.com:8443/webhook",
    "https://user:pass@connectors.api.openai.com/webhook",
    "https://connectors.api.openai.com/webhook#part",
    "https://connectors.api.openai.com.evil.example/webhook",
    "https://api.openai.com/webhook",
    "https://127.0.0.1/webhook",
    `https://connectors.api.openai.com/${"a".repeat(2000)}`,
  ])("refuses %s", (url) => {
    expect(callbackUrlProblem(url)).not.toBeNull();
  });
});

describe("webhookSecretBytes", () => {
  it("takes whsec_ and the base64 of 24 to 64 bytes", () => {
    expect(webhookSecretBytes(secret(24))).toHaveLength(24);
    expect(webhookSecretBytes(secret(64))).toHaveLength(64);
  });

  it.each([
    ["too short", secret(23)],
    ["too long", secret(65)],
    ["without its prefix", secret(32).slice("whsec_".length)],
    ["not base64", "whsec_!!!!"],
    ["badly padded", `${secret(32)}=`],
  ])("refuses a secret %s", (_, value) => {
    expect(webhookSecretBytes(value)).toBeNull();
  });
});

describe("cursors", () => {
  it("round-trip, and refuse what open-bot didn't make", () => {
    const cursor = {
      micros: BigInt("1765000000123456"),
      id: "8d1f8f8e-0000-4000-8000-000000000001",
    };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(decodeCursor(encodeCursor(START_CURSOR))).toEqual(START_CURSOR);
    for (const bad of ["", "n1_x_y", "n2_1_8d1f8f8e-0000-4000-8000-000000000001", "n1_1_zz"])
      expect(decodeCursor(bad)).toBeNull();
  });
});

describe("canonicalJson", () => {
  it("writes equal arguments the same however their keys were ordered", () => {
    expect(canonicalJson({ b: [1, { d: 1, c: 2 }], a: null })).toBe(
      canonicalJson({ a: null, b: [1, { c: 2, d: 1 }] }),
    );
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });
});

describe("events", () => {
  it("offers one event per kind it carries, and none for the rest", () => {
    expect(chatgptEventFor("approval")).toBe("approval_requested");
    expect(chatgptEventFor("takeover_request")).toBe("takeover_requested");
    expect(chatgptEventFor("cap_reached")).toBeNull();
    expect(chatgptEventFor("toString")).toBeNull();
    for (const event of CHATGPT_EVENTS) {
      expect(event.delivery).toEqual(["webhook"]);
      expect((event.payloadSchema as { required: string[] }).required).toContain("text");
    }
  });

  it("opens each notification where open-bot shows it", () => {
    const base = { chatId: null, runId: null };
    expect(notificationPath({ ...base, kind: "approval" })).toBe("/approvals");
    expect(notificationPath({ ...base, kind: "run_finished", pageId: "p1", chatId: "c1" })).toBe(
      "/pages/p1",
    );
    expect(notificationPath({ ...base, kind: "run_failed", chatId: "c1", runId: "r1" })).toBe(
      "/chats/c1#run-r1",
    );
    expect(notificationPath({ ...base, kind: "cap_reached" })).toBe("/");
  });
});
