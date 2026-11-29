import { describe, expect, it, vi } from "vitest";
import { COMPOSER_FOCUS_WAIT_MS, createComposerFocus } from "./composer-focus";

describe("handing the focus to a chat's message box", () => {
  it("focuses the box now when its chat is already on screen", () => {
    const focus = createComposerFocus();
    const box = { chatId: "new", focus: vi.fn() };
    focus.request("new", box);
    expect(box.focus).toHaveBeenCalledOnce();
    expect(focus.take("new")).toBe(false);
  });

  // The new group's dialog closed while the chat being left was still on screen: its box got the
  // focus and then went away with it, so the new chat opened with nothing focused.
  it("never gives it to the box of the chat being left, and waits for the new one", () => {
    const focus = createComposerFocus();
    const leaving = { chatId: "old", focus: vi.fn() };
    focus.request("new", leaving);
    expect(leaving.focus).not.toHaveBeenCalled();
    expect(focus.take("old")).toBe(false);
    expect(focus.take("new")).toBe(true);
  });

  it("waits when no box is on screen yet, and hands it over once", () => {
    const focus = createComposerFocus();
    focus.request("new", null);
    expect(focus.take("new")).toBe(true);
    expect(focus.take("new")).toBe(false);
  });

  // The new chat never showed: the request stayed and focused that chat's box whenever you next
  // opened it, much later.
  it("gives up once the chat hasn't shown for a while", () => {
    let now = 0;
    const focus = createComposerFocus(() => now);
    focus.request("new", null);
    now = COMPOSER_FOCUS_WAIT_MS + 1;
    expect(focus.take("new")).toBe(false);
    now += 60_000;
    expect(focus.take("new")).toBe(false);

    // Within the wait it's handed over.
    focus.request("new", null);
    now += COMPOSER_FOCUS_WAIT_MS;
    expect(focus.take("new")).toBe(true);
  });
});
