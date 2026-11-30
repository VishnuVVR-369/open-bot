import { describe, expect, it } from "vitest";
import type { OutboxItem } from "../../../lib/outbox";
import { backoff, sendFailure, uploadFailure } from "./failures";
import {
  editedMentions,
  editedMessage,
  lastActive,
  pendingMessages,
  pendingText,
  signOutWarning,
  unsentByChat,
} from "./pending";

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
  chatGone: false,
  ...change,
});

describe("where an unsent message stands", () => {
  it("says once, under the last, that a gone chat refused its messages, with how many to delete", () => {
    const gone = { failed: true, chatGone: true, error: "That chat is archived." };
    const result = pendingMessages(
      [item("a1", "a", gone), item("a2", "a", gone), item("b1", "b", { failed: true })],
      new Set(),
      true,
    );
    expect(result.map((entry) => [entry.showStatus, entry.refusedWithChat])).toEqual([
      [false, 2],
      [true, 2],
      [true, 0],
    ]);
  });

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

  it("says where a run of messages stands once, under the last of them in its chat", () => {
    const items = [
      item("a1", "a"),
      item("b1", "b"),
      item("a2", "a"),
      item("c1", "c", { attempted: true, failed: true, error: "No." }),
      item("c2", "c", { attempted: true, failed: true, error: "No." }),
      item("c3", "c"),
      item("c4", "c"),
    ];
    const shown = pendingMessages(items, new Set(), false);
    expect(shown.map((entry) => [entry.item.clientId, entry.showStatus])).toEqual([
      ["a1", false],
      ["b1", true],
      ["a2", true],
      // Each refused one says why; what waits behind them says so once.
      ["c1", true],
      ["c2", true],
      ["c3", false],
      ["c4", true],
    ]);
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

  it("moves a chat you just wrote in to the top of the list", () => {
    const unsent = unsentByChat([item("a1", "a", { createdAt: "2026-11-30T10:05:00.000Z" })]);
    expect(lastActive("2026-11-30T09:00:00.000Z", unsent.get("a"))).toBe(
      "2026-11-30T10:05:00.000Z",
    );
    // A reply that came after it wins, and a chat with nothing unsent keeps its own time.
    expect(lastActive("2026-11-30T11:00:00.000Z", unsent.get("a"))).toBe(
      "2026-11-30T11:00:00.000Z",
    );
    expect(lastActive("2026-11-30T09:00:00.000Z", undefined)).toBe("2026-11-30T09:00:00.000Z");
  });
});

describe("signing out", () => {
  it("says first that it deletes what hasn't been sent", () => {
    expect(signOutWarning(0)).toBe(
      "This phone stops getting notifications until you sign in again.",
    );
    expect(signOutWarning(1)).toBe(
      "1 message you wrote hasn't been sent yet. Signing out deletes it. This phone stops getting notifications until you sign in again.",
    );
    expect(signOutWarning(3)).toMatch(
      /^3 messages you wrote haven't been sent yet\. Signing out deletes them\./,
    );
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
    // A server's words for its own failure are internal: the line under the message is plain.
    expect(sendFailure(answer(500, "INTERNAL", "connect ECONNREFUSED 127.0.0.1:7070"))).toEqual({
      kind: "retry",
      message: "open-bot had a problem. Trying again.",
    });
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
    // The server has a message with this id already: it isn't sent again.
    expect(sendFailure(answer(409, "CONFLICT"))).toEqual({ kind: "alreadySent" });
    expect(sendFailure(answer(409, "STATE_CONFLICT"))).toMatchObject({ kind: "failed" });
    expect(sendFailure(answer(401, "UNAUTHORIZED"))).toEqual({ kind: "signedOut" });
  });

  it("keeps an upload that ran out of tries, and stops at one the server refused", () => {
    expect(
      uploadFailure({ kind: "failed", message: "x", retryLater: "unreachable" }, "a.txt"),
    ).toEqual({ kind: "retry", message: "Couldn't reach open-bot. Trying again." });
    // The server answered, so it's not the connection: say so, without its internal words.
    expect(uploadFailure({ kind: "failed", message: "x", retryLater: "server" }, "a.txt")).toEqual({
      kind: "retry",
      message: "open-bot had a problem. Trying again.",
    });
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

describe("editing an unsent message", () => {
  it("trims the words, as the composer does, and works the mentions out from them", () => {
    const members = [{ id: "rex", name: "Rex" }];
    expect(editedMessage({ text: "hi", mentions: [] }, "  @Rex book it \n", members, true)).toEqual(
      { text: "@Rex book it", mentions: ["rex"] },
    );
  });
});
