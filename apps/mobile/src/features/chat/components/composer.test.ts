import type { Attachment } from "@open-bot/api";
import { act, createElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  pick: vi.fn(),
  upload: vi.fn(),
  queue: vi.fn(),
  onSent: vi.fn(),
  cancel: vi.fn(),
  online: true,
  drafts: new Map<string, string>(),
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock("expo-document-picker", () => ({ getDocumentAsync: state.pick }));
vi.mock("expo-image-picker", () => ({}));
vi.mock("expo-router", () => ({ useFocusEffect: () => {} }));
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  TextInput: "TextInput",
  View: "View",
  StyleSheet: { create: (styles: unknown) => styles },
}));
vi.mock("lucide-react-native", () =>
  Object.fromEntries(
    [
      "AlertCircle",
      "ArrowUp",
      "Clock",
      "Camera",
      "FileUp",
      "Image",
      "Mic",
      "Paperclip",
      "Plus",
      "RotateCcw",
      "Square",
      "X",
    ].map((name) => [name, name]),
  ),
);
vi.mock("@/features/teammates/components/teammate-avatar", () => ({
  TeammateAvatar: "TeammateAvatar",
}));
vi.mock("@/components/sheet", () => ({ Sheet: "Sheet", SheetItem: "SheetItem" }));
vi.mock("@/components/text", () => ({ Text: "Text" }));
vi.mock("@/components/offline-line", () => ({
  OfflineLine: ({ testID }: { testID?: string }) => createElement("View", { testID }),
}));
vi.mock("@/lib/api", () => ({ api: { runs: { cancel: vi.fn() } } }));
vi.mock("@/lib/network", () => ({ useOnline: () => state.online }));
vi.mock("@/lib/outbox", () => ({ OutboxError: class OutboxError extends Error {} }));
vi.mock("@/features/chat/outbox/use-outbox", () => ({ queueMessage: state.queue }));
vi.mock("@/features/chat/dictation", () => ({
  useDictation: () => ({ listening: false, cancel: state.cancel }),
}));
vi.mock("@/features/chat/drafts", () => ({
  readDraft: async () => "",
  writeDraft: (chatId: string, text: string) => void state.drafts.set(chatId, text),
}));
vi.mock("@/lib/errors", () => ({ errorMessage: () => "Couldn't send. Try again." }));
vi.mock("@/lib/haptics", () => ({
  haptics: {
    tap: () => {},
    press: () => {},
    success: () => {},
    warning: () => {},
    error: () => {},
  },
}));
// The real attachments hook, which the app imports through the `@/` alias the tests don't have.
vi.mock("@/features/chat/use-attachments", () => import("../use-attachments"));
vi.mock("../../files/uploads", () => ({ uploadAttachment: state.upload }));
vi.mock(
  "@/features/files/components/pick-sheet",
  () => import("../../files/components/pick-sheet"),
);
vi.mock("@/theme", () => ({
  fonts: { sans: "sans" },
  radius: { xl: 10, lg: 8 },
  space: (value: number) => value,
  useColors: () => ({}),
}));
vi.mock("@/theme/mix", () => ({ mix: () => "black" }));

import { Composer } from "./composer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReactTestRenderer;
const attachment = (id: string): Attachment => ({
  name: `${id}.txt`,
  path: `uploads/${id}`,
  mime: "text/plain",
  size: 1,
});
const button = (id: string) =>
  root.root.findAll((node) => typeof node.type === "string" && node.props.testID === id)[0]!;
async function pick(name: string) {
  state.pick.mockResolvedValueOnce({
    canceled: false,
    assets: [{ uri: `file://${name}`, name, size: 1, mimeType: "text/plain" }],
  });
  await act(async () => {
    button("attach-files").props.onPress();
  });
}
const chips = () =>
  root.root.findAll((node) => String(node.type) === "View" && node.props.testID === "attachment");

const props = (members: { id: string; name: string }[] = [], isGroup = false) =>
  createElement(Composer, {
    chatId: "a",
    placeholder: "Reply",
    members: members as never,
    isGroup,
    activeRun: null,
    onSent: state.onSent,
  });
const input = () =>
  root.root.findAll(
    (node) => typeof node.type === "string" && node.props.testID === "composer-input",
  )[0]!;
async function type(text: string) {
  await act(async () => {
    input().props.onChangeText(text);
  });
}
async function press(id: string) {
  await act(async () => {
    button(id).props.onPress();
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  state.online = true;
  state.drafts.clear();
  state.upload.mockResolvedValue({ kind: "complete", attachment: attachment("first") });
  state.queue.mockResolvedValue({});
  await act(async () => {
    root = create(props());
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
});

describe("sending through the outbox", () => {
  it("keeps the message, with its mentions, and empties the box at once", async () => {
    await act(async () => {
      root.update(props([{ id: "t1", name: "Ada" }], true));
    });
    await type("  @Ada look at this  ");
    let kept!: () => void;
    state.queue.mockReturnValueOnce(new Promise<void>((done) => (kept = done)));
    await press("send");
    // Shown as sending in the chat already: the box is empty while it's kept.
    expect(input().props.value).toBe("");
    expect(state.queue).toHaveBeenCalledWith({
      chatId: "a",
      text: "@Ada look at this",
      mentions: ["t1"],
      attachments: [],
      files: [],
    });
    await act(async () => kept());
    expect(state.onSent).toHaveBeenCalledOnce();
  });

  it("gives back what you wrote, and says why, when it can't be kept", async () => {
    await type("Hello");
    const { OutboxError } = await import("@/lib/outbox");
    state.queue.mockRejectedValueOnce(new OutboxError("50 messages are waiting to send already."));
    await press("send");
    expect(input().props.value).toBe("Hello");
    expect(state.drafts.get("a")).toBe("Hello");
    expect(
      root.root.findAll((node) => node.props.accessibilityRole === "alert")[0]!.props.children,
    ).toBe("50 messages are waiting to send already.");
    expect(state.onSent).not.toHaveBeenCalled();
  });

  it("says you're offline, and keeps files picked offline to go with the message", async () => {
    state.online = false;
    await act(async () => {
      root.update(props());
    });
    expect(button("composer-offline")).toBeDefined();
    await pick("offline.txt");
    // Not uploaded now: it waits, and the message can carry it.
    expect(state.upload).not.toHaveBeenCalled();
    await type("See this");
    await press("send");
    expect(state.queue.mock.calls[0]![0]).toMatchObject({
      attachments: [],
      files: [{ uri: "file://offline.txt", name: "offline.txt", size: 1, mime: "text/plain" }],
    });
    expect(chips()).toHaveLength(0);
  });

  it("uploads waiting files once you're back online", async () => {
    state.online = false;
    await act(async () => {
      root.update(props());
    });
    await pick("later.txt");
    expect(state.upload).not.toHaveBeenCalled();
    state.online = true;
    await act(async () => {
      root.update(props());
    });
    expect(state.upload).toHaveBeenCalledOnce();
  });

  it("puts a file that loses its connection mid-upload back to waiting", async () => {
    state.upload.mockResolvedValueOnce({
      kind: "failed",
      message: "The upload didn't go through. Check your connection.",
      retryLater: "unreachable",
    });
    await pick("flaky.txt");
    await type("Here");
    await press("send");
    expect(state.queue.mock.calls[0]![0].files).toHaveLength(1);
  });
});

describe("attachments while a message is being kept", () => {
  it("keeps a file picked meanwhile for the next message", async () => {
    await pick("first.txt");
    let kept!: () => void;
    state.queue.mockReturnValueOnce(new Promise<void>((done) => (kept = done)));
    await press("send");
    expect(state.queue.mock.calls[0]![0].attachments).toEqual([attachment("first")]);
    state.upload.mockResolvedValueOnce({ kind: "complete", attachment: attachment("second") });
    await pick("second.txt");
    expect(chips()).toHaveLength(2);
    await act(async () => kept());
    expect(chips()).toHaveLength(1);
    expect(
      root.root.findAll((node) => node.props.accessibilityLabel === "Remove second.txt"),
    ).toHaveLength(1);
    await press("send");
    expect(state.queue.mock.calls.at(-1)![0].attachments).toEqual([attachment("second")]);
  });

  it("keeps the files when the message can't be kept", async () => {
    await pick("first.txt");
    state.queue.mockRejectedValueOnce(new Error("disk"));
    await press("send");
    expect(chips()).toHaveLength(1);
    expect(state.onSent).not.toHaveBeenCalled();
  });
});
