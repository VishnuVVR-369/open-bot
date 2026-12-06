import type { UserMessageItem } from "@open-bot/domain";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The words themselves need the app's data (mentions, links); only what's around them is tested.
vi.mock("./message-text", () => ({ MessageText: ({ text }: { text: string }) => text }));

const { SteeredMessage } = await import("./items");

const steered: UserMessageItem = {
  id: "user-m1",
  kind: "user_message",
  text: "Use the window seat",
  messageId: "m1",
  variant: "message",
  status: "completed",
  startedAt: "2026-12-06T10:00:00.000Z",
  completedAt: "2026-12-06T10:00:00.000Z",
};

const render = (item: UserMessageItem) =>
  renderToStaticMarkup(createElement(SteeredMessage, { item }));

describe("a message sent into a turn", () => {
  // It shows in the turn instead of as a message of its own, so the mark must come with it.
  it("says it came via ChatGPT when it did", () => {
    expect(render({ ...steered, via: "chatgpt" })).toMatch(
      /data-testid="message-via"[^>]*>via ChatGPT</,
    );
  });

  it("has no mark when sent in open-bot", () => {
    expect(render(steered)).not.toContain("message-via");
  });
});
