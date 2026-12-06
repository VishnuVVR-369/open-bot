import type { TimelineItem } from "@open-bot/domain";
import { act, createElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  View: "View",
  StyleSheet: { create: (styles: unknown) => styles },
}));
vi.mock("lucide-react-native", () =>
  Object.fromEntries(
    ["AlertTriangle", "CircleCheck", "Hand", "RotateCcw", "Undo2"].map((name) => [name, name]),
  ),
);
vi.mock("@/components/button", () => ({ Button: "Button" }));
vi.mock("@/components/text", () => ({ Text: "Text" }));
vi.mock("@/features/chat/components/foldable-text", () => ({ FoldableText: "FoldableText" }));
vi.mock("@/features/files/components/file-chip", () => ({ FileChip: "FileChip" }));
vi.mock("@/features/files/components/image-thumb", () => ({ ImageThumb: "ImageThumb" }));
vi.mock("@/features/computer/screens", () => ({ screenHref: () => "" }));
vi.mock("@/features/chat/step-text", () => ({ handBackText: () => "", takeoverTitle: () => "" }));
vi.mock("@/theme", () => ({
  radius: { lg: 12, full: 999 },
  space: (n: number) => n * 4,
  useColors: () => ({}),
}));
vi.mock("@/theme/mix", () => ({ mix: () => "" }));

const { SentIntoTurn } = await import("./item-cards");

type Steered = Extract<TimelineItem, { kind: "user_message" }>;

function render(item: Steered) {
  let renderer: ReactTestRenderer | undefined;
  act(() => {
    renderer = create(createElement(SentIntoTurn, { item }));
  });
  return renderer!.root;
}

const steered: Steered = {
  id: "user-m1",
  kind: "user_message",
  text: "Use the window seat",
  messageId: "m1",
  variant: "message",
  status: "completed",
  startedAt: "2026-12-06T10:00:00.000Z",
  completedAt: "2026-12-06T10:00:00.000Z",
};

describe("a message sent into a turn", () => {
  // It shows in the turn instead of as a message of its own, so the mark must come with it.
  it("says it came via ChatGPT when it did", () => {
    const root = render({ ...steered, via: "chatgpt" });
    const mark = root.findByProps({ testID: "message-via" });
    expect(mark.props.children).toBe("via ChatGPT");
  });

  it("has no mark when sent in open-bot", () => {
    const root = render(steered);
    expect(root.findAllByProps({ testID: "message-via" })).toHaveLength(0);
  });
});
