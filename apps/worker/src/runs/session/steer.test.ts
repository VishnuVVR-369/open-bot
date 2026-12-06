import { describe, expect, it, vi } from "vitest";
import type { CodexClient } from "@open-bot/agent";
import type { TimelineItem } from "@open-bot/domain";
import type { Context } from "../../context";
import type { Chat, Run, Teammate } from "../../core/db-types";
import { RunSession, type SessionServices } from "./run-session";

/** A session in the middle of a turn, whose items are caught instead of written. */
function turnInProgress() {
  const ctx = { log: { warn: vi.fn(), error: vi.fn() } } as unknown as Context;
  const services = { skillInputs: async () => [] } as unknown as SessionServices;
  const session = new RunSession(
    ctx,
    services,
    { id: "run", chatId: "chat", lane: "chat" } as Run,
    { id: "teammate", name: "Ada" } as Teammate,
    { id: "chat" } as Chat,
  );
  const request = vi.fn(async () => ({}));
  Object.assign(session, { client: { request } as unknown as CodexClient });
  session.threadId = "thread";
  session.turnId = "turn";
  session.finish = () => {};
  const items: TimelineItem[] = [];
  vi.spyOn(session, "putItem").mockImplementation((item) => void items.push(item));
  return { session, request, items };
}

describe("a message joining a turn", () => {
  it("shows in the turn with the app it was sent from", async () => {
    const { session, request, items } = turnInProgress();
    const steered = await session.steer("message", "Use the window seat", {
      text: "Use the window seat",
      variant: "message",
      via: "chatgpt",
    });

    expect(steered).toBe(true);
    expect(request).toHaveBeenCalledWith("turn/steer", expect.anything());
    expect(items).toEqual([
      expect.objectContaining({
        kind: "user_message",
        messageId: "message",
        text: "Use the window seat",
        via: "chatgpt",
      }),
    ]);
  });

  it("has no mark when sent in open-bot", async () => {
    const { session, items } = turnInProgress();
    await session.steer("message", "Use the window seat");

    expect(items).toHaveLength(1);
    expect(items[0]).not.toHaveProperty("via");
  });
});
