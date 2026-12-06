import type { ApprovalItem, CommandItem } from "@open-bot/domain";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

const { ApprovalCard, CommandStep } = await import("./items");

const push: CommandItem = {
  id: "x1",
  kind: "command",
  command: "git push origin fix/x",
  status: "completed",
  exitCode: 0,
  output: "",
  startedAt: "2026-12-06T10:00:00.000Z",
  completedAt: "2026-12-06T10:00:01.000Z",
} as unknown as CommandItem;

const text = (html: string) => html.replace(/<[^>]+>/g, "");

describe("a command you approved just before it ran", () => {
  // The approval line folds into the command step, so the step must say where you approved it.
  it("says it was approved via ChatGPT when it was", () => {
    const html = renderToStaticMarkup(
      createElement(CommandStep, { item: push, approved: true, via: "chatgpt" }),
    );
    expect(text(html)).toContain("you approved via ChatGPT");
  });

  it("says only that you approved it when you did in open-bot", () => {
    const html = renderToStaticMarkup(createElement(CommandStep, { item: push, approved: true }));
    expect(text(html)).toContain("you approved");
    expect(text(html)).not.toContain("via");
  });
});

describe("a decided approval", () => {
  // Who decided stays whole, outside the part that gives way to a long command.
  it("keeps who decided, and through which app, apart from the title", () => {
    const item = {
      id: "a1",
      kind: "approval",
      decision: "denied",
      decidedVia: "chatgpt",
      approvalKind: "action",
      title: "Delete downloads",
    } as unknown as ApprovalItem;
    const html = renderToStaticMarkup(createElement(ApprovalCard, { item, teammateName: "Iris" }));
    expect(html).toMatch(/<span class="shrink-0">You denied via ChatGPT:<\/span>/);
    expect(text(html)).toContain("Delete downloads");
  });
});
