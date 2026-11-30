import { describe, expect, it } from "vitest";
import type { OutboxItem } from "../../../lib/outbox";
import { backoff, sendFailure, uploadFailure } from "./failures";
import { editedMentions, pendingMessages, pendingText, unsentByChat } from "./pending";

const item = (clientId: string, chatId: string, change: Partial<OutboxItem> = {}): OutboxItem => ({
  clientId,
  userId: "u1",
  chatId,
  text: clientId,
  mentions: [],
  attachments: [],
  files: [],
  createdAt: "2026-11-30T10:00:00.000Z",
  attempted: false,
  attempts: 0,
  nextAttemptAt: 0,
  error: null,
  failed: false,
  ...change,
});

describe("where an unsent message stands", () => {
  it("holds what comes after a refused message in its chat only", () => {
    const items = [
      item("a1", "a", { attempted: true, failed: true, error: "No." }),
      item("a2", "a"),
      item("b1", "b", { attempted: true }),
      item("b2", "b", { attempted: true, attempts: 2, error: "Couldn't reach open-bot." }),
    ];
    const shown = pendingMessages(items, new Set(["b1"]), true);
    expect(shown.map((entry) => entry.status)).toEqual(["failed", "held", "sending", "retrying"]);
    expect(shown.map((entry) => [entry.canEdit, entry.canDelete])).toEqual([
      [false, true],
      [true, true],
      // Being sent, or unanswered: the server may have it.
      [false, false],
      [false, false],
    ]);
  });

  it("waits for a connection offline", () => {
    const shown = pendingMessages([item("a1", "a")], new Set(), false);
    expect(shown[0]).toMatchObject({ status: "offline", canEdit: true, canDelete: true });
    expect(pendingText("offline", null)).toBe("Waiting for a connection");
    // About to go online: nothing to say, so a quick send shows no flash of words.
    expect(pendingText("queued", null)).toBeNull();
    expect(pendingText("failed", "That chat is archived.")).toBe(
      "Not sent. That chat is archived.",
    );
  });

  it("sums up each chat for the chat list", () => {
    const summary = unsentByChat([
      item("a1", "a"),
      item("b1", "b", { failed: true }),
      item("a2", "a"),
    ]);
    expect(summary.get("a")).toMatchObject({ count: 2, failed: false, latest: { clientId: "a2" } });
    expect(summary.get("b")).toMatchObject({ count: 1, failed: true });
  });
});

describe("editing a message's words", () => {
  const members = [
    { id: "t1", name: "Ada" },
    { id: "t2", name: "Kit" },
  ];
  it("works out the named mentions again, and keeps the ones it carried without naming", () => {
    const asked = { text: "@Ada what about this?", mentions: ["t1", "t2"] };
    // Kit was asked about their page, without being named: still asked.
    expect(editedMentions(asked, "What about this?", members, true)).toEqual(["t2"]);
    expect(editedMentions(asked, "@Kit and @Ada?", members, true).sort()).toEqual(["t1", "t2"]);
    expect(editedMentions({ text: "Hi", mentions: [] }, "@Ada hi", members, false)).toEqual([]);
  });
});

describe("sorting failures", () => {
  const answer = (status: number, code: string, message = "Refused.", defined = true) =>
    Object.assign(new Error(message), { status, code, defined });

  it("tries again when no answer came or the server failed", () => {
    expect(sendFailure(new TypeError("Network request failed")).kind).toBe("retry");
    expect(sendFailure(new Error("fetch failed: timeout")).kind).toBe("retry");
    expect(sendFailure(new DOMException("Aborted", "AbortError")).kind).toBe("retry");
    for (const status of [500, 502, 503, 408, 429])
      expect(sendFailure(answer(status, "X", "Busy", false)).kind).toBe("retry");
  });

  it("stops at the server's refusal, the whole chat when the chat is gone", () => {
    expect(sendFailure(answer(400, "BAD_REQUEST", "Write a message first."))).toEqual({
      kind: "failed",
      message: "Write a message first.",
      wholeChat: false,
    });
    expect(sendFailure(answer(403, "FORBIDDEN", "Not yours."))).toMatchObject({
      kind: "failed",
      wholeChat: false,
    });
    expect(sendFailure(answer(404, "NOT_FOUND", "That chat is archived."))).toEqual({
      kind: "failed",
      message: "That chat is archived.",
      wholeChat: true,
    });
    expect(sendFailure(answer(409, "CONFLICT"))).toMatchObject({ kind: "failed" });
    expect(sendFailure(answer(401, "UNAUTHORIZED"))).toEqual({ kind: "signedOut" });
  });

  it("keeps an upload that ran out of tries, and stops at one the server refused", () => {
    expect(uploadFailure({ kind: "failed", message: "x", unreachable: true }, "a.txt").kind).toBe(
      "retry",
    );
    expect(uploadFailure({ kind: "failed", message: "Too big." }, "a.txt")).toEqual({
      kind: "failed",
      message: "a.txt: Too big.",
      wholeChat: false,
    });
    expect(uploadFailure({ kind: "signedOut" }, "a.txt")).toEqual({ kind: "signedOut" });
  });

  it("backs off from 2 seconds to at most a minute", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(backoff)).toEqual([
      2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000,
    ]);
  });
});
