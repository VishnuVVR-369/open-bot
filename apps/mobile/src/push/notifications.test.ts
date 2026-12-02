import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  displayed,
  cancel,
  cancelById,
  display,
  send,
  getApproval,
  decideApproval,
  tray,
  progress,
  createChannels,
  outbox,
} = vi.hoisted(() => ({
  /** The phone's unsent messages (`lib/outbox`). */
  outbox: {
    items: [] as { chatId: string; userId: string; failed?: boolean }[],
    /** The app is open and signed in, so something sends what's queued. */
    active: true,
    enqueue: vi.fn(async (_message: unknown) => ({})),
  },
  /** What's shown, by notification id, as Notifee keeps it: showing an id again replaces it. */
  tray: new Map<string, { id: string; title?: string; body?: string }>(),
  displayed: vi.fn(),
  cancel: vi.fn(),
  cancelById: vi.fn(),
  display: vi.fn(),
  send: vi.fn(),
  getApproval: vi.fn(),
  decideApproval: vi.fn(),
  progress: { handle: vi.fn(), endRun: vi.fn() },
  createChannels: vi.fn(async (_channels: { id: string; badge?: boolean }[]) => {}),
}));
vi.mock("../../modules/run-progress", () => ({ default: progress }));

vi.mock("@notifee/react-native", () => ({
  default: {
    getDisplayedNotifications: displayed,
    cancelDisplayedNotification: cancel,
    cancelNotification: cancelById,
    displayNotification: display,
    createChannels,
  },
  AndroidImportance: { HIGH: 4, DEFAULT: 3, LOW: 2 },
  AndroidCategory: { MESSAGE: "msg" },
  AndroidStyle: { BIGTEXT: 1, MESSAGING: 3 },
  EventType: { ACTION_PRESS: 2 },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "11111111-1111-4111-8111-111111111111" }));
vi.mock("react-native", () => ({ AppState: { currentState: "active" } }));
vi.mock("@/lib/api", () => ({
  api: { chats: { send }, approvals: { get: getApproval, decide: decideApproval } },
}));
vi.mock("@/lib/realtime", () => ({ visibleChat: { get: () => null } }));
vi.mock("@/lib/outbox", () => ({
  outboxLoaded: async () => {},
  getOutbox: () => ({ items: outbox.items }),
  enqueueMessage: outbox.enqueue,
  outboxSaved: async () => {},
  outboxSenderActive: () => outbox.active,
}));
vi.mock("@/theme/colors", () => ({ palette: { light: { foreground: "#14161B" } } }));

import type { Event } from "@notifee/react-native";
import { ORPCError } from "@orpc/client";
import {
  clearChatNotifications,
  ensureChannels,
  handleNotificationEvent,
  handlePushData,
} from "./notifications";
import { unsentReplyId } from "./payload";
import { VersionMismatchError } from "../lib/version-check";

/** What a call ends in while the server refuses this build, older than it or newer. */
const olderBuild = () => new VersionMismatchError({ app: 3, server: 4 });
const newerBuild = () => new VersionMismatchError({ app: 5, server: 4 });

const shown = [
  { id: "reply-a", notification: { data: { chatId: "a" } } },
  { id: "reply-b", notification: { data: { chatId: "b" } } },
  { id: "approval-a", notification: { data: { chatId: "a", approvalId: "approval" } } },
];

beforeEach(() => {
  vi.clearAllMocks();
  outbox.items = [];
  outbox.active = true;
  displayed.mockResolvedValue(shown);
  cancel.mockResolvedValue(undefined);
  tray.clear();
  display.mockImplementation(async (notification: { id: string }) => {
    tray.set(notification.id, notification);
  });
  cancelById.mockImplementation(async (id: string) => {
    tray.delete(id);
  });
  getApproval.mockResolvedValue({ status: "pending" });
  decideApproval.mockResolvedValue({ status: "approved" });
});

describe("native notification rendering and decisions", () => {
  it("renders a replyable message with a native messaging style and free-form RemoteInput", async () => {
    await handlePushData({
      type: "notification",
      tag: "reply",
      kind: "run_finished",
      title: "Rex replied",
      body: "All done",
      chatId: "chat",
      teammateId: "rex",
      url: "/chats/chat",
    });
    expect(display).toHaveBeenCalledWith(
      expect.objectContaining({
        // Kept as it is: notifications shown before an app update carry it and still reply with it.
        data: expect.objectContaining({ replyChatId: "chat", replyTeammateId: "rex" }),
        android: expect.objectContaining({
          category: "msg",
          style: expect.objectContaining({
            type: 3,
            messages: [expect.objectContaining({ text: "All done" })],
          }),
          actions: [
            expect.objectContaining({
              pressAction: { id: "reply" },
              input: { placeholder: "Reply", allowFreeFormInput: true },
            }),
          ],
        }),
      }),
    );
  });

  const approvalEvent = {
    type: 2,
    detail: {
      pressAction: { id: "approve" },
      notification: {
        id: "approval",
        title: "Approval",
        data: { approvalId: "a1", url: "/approvals/a1" },
      },
    },
  } as unknown as Event;

  it("replaces a stale action with the actual decision from another device", async () => {
    decideApproval.mockRejectedValue(
      new ORPCError("ALREADY_DECIDED", { defined: true, status: 409, data: { status: "denied" } }),
    );
    await handleNotificationEvent(approvalEvent);
    expect(display).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Already denied elsewhere",
        android: expect.objectContaining({ timeoutAfter: 4000 }),
      }),
    );
  });

  it("keeps an unreachable approval action visible and directs the owner to the app", async () => {
    decideApproval.mockRejectedValue(new TypeError("offline"));
    await handleNotificationEvent(approvalEvent);
    expect(display).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't reach open-bot", body: "Open to decide." }),
    );
    expect(display.mock.calls[0]![0].android.timeoutAfter).toBeUndefined();
  });

  it("decides nothing on a build the server refuses, and says which side to update", async () => {
    decideApproval.mockRejectedValue(olderBuild());
    await handleNotificationEvent(approvalEvent);
    expect(display).toHaveBeenCalledWith(
      expect.objectContaining({
        id: approvalEvent.detail.notification!.id,
        title: "Not decided: update the app",
        body: "Open to see why.",
      }),
    );
    // It stays until you open it, like one that couldn't reach open-bot.
    expect(display.mock.calls[0]![0].android.timeoutAfter).toBeUndefined();

    display.mockClear();
    decideApproval.mockRejectedValue(newerBuild());
    await handleNotificationEvent(approvalEvent);
    expect(display.mock.calls[0]![0].title).toBe("Not decided: the server is behind");
  });

  it("still shows an approval it couldn't check on a build the server refuses", async () => {
    getApproval.mockRejectedValue(olderBuild());
    await handlePushData({
      type: "notification",
      tag: "approval",
      kind: "approval",
      title: "Rex wants to send an email",
      body: "To the landlord",
      approvalId: "approval",
      teammateId: "rex",
      url: "/approvals/approval",
    });
    expect(display).toHaveBeenCalledTimes(1);
  });

  it("hands run progress to the native module, and ends it with the run's result", async () => {
    await handlePushData({
      type: "run-progress",
      tag: "run-progress:r1",
      runId: "r1",
      runState: "waiting",
      sentAt: "2026-11-22T10:00:20.000Z",
      title: "Rex is waiting for you",
      body: "Waiting for your approval",
      chatId: "chat",
    });
    expect(progress.handle).toHaveBeenCalledWith({
      type: "run-progress",
      tag: "run-progress:r1",
      runId: "r1",
      runState: "waiting",
      sentAt: "2026-11-22T10:00:20.000Z",
      title: "Rex is waiting for you",
      body: "Waiting for your approval",
      chatId: "chat",
    });
    expect(display).not.toHaveBeenCalled();
    // An approval along the way leaves the progress; the result removes it.
    await handlePushData({
      type: "notification",
      tag: "a1",
      kind: "approval",
      title: "Approve?",
      approvalId: "a1",
      runId: "r1",
    });
    expect(progress.endRun).not.toHaveBeenCalled();
    await handlePushData({
      type: "notification",
      tag: "r1",
      kind: "run_finished",
      title: "Rex replied",
      body: "Booked",
      runId: "r1",
    });
    expect(progress.endRun).toHaveBeenCalledWith("r1");
    expect(tray.get("r1")?.title).toBe("Rex replied");
  });

  it("does not display an approval push that arrived after its decision", async () => {
    getApproval.mockResolvedValue({ status: "denied" });
    await handlePushData({
      type: "notification",
      tag: "late",
      kind: "approval",
      title: "Approve?",
      approvalId: "a1",
    });
    expect(display).not.toHaveBeenCalled();
  });
});

describe("notification channels", () => {
  it("keeps running work silent and off the app's icon, where the other channels badge", async () => {
    await ensureChannels();
    const channels = createChannels.mock.calls[0]![0];
    const running = channels.find((channel) => channel.id === "running");
    expect(running).toMatchObject({ name: "Running work", importance: 2, vibration: false });
    expect(running?.badge).toBe(false);
    expect(channels.find((channel) => channel.id === "messages")).not.toHaveProperty("badge");
  });
});

describe("clearing displayed chat notifications", () => {
  it("clears replies for the visible chat and preserves approvals and other chats", async () => {
    await clearChatNotifications("a", () => true);
    expect(cancel.mock.calls).toEqual([["reply-a"]]);
  });

  it("keeps an unsent reply: its notification is the only copy of what you typed", async () => {
    displayed.mockResolvedValue([
      ...shown,
      { id: "unsent-a", notification: { data: { chatId: "a", unsentReply: "true" } } },
    ]);
    await clearChatNotifications("a", () => true);
    expect(cancel.mock.calls).toEqual([["reply-a"]]);
  });

  it("keeps notifications if focus is lost while fetching displayed notifications", async () => {
    let resolve!: (value: typeof shown) => void;
    displayed.mockReturnValue(new Promise((done) => (resolve = done)));
    let visible = true;
    const pending = clearChatNotifications("a", () => visible);
    visible = false;
    resolve(shown);
    await pending;
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe("replying from a notification", () => {
  const reply = (input: string) =>
    ({
      type: 2,
      detail: {
        pressAction: { id: "reply" },
        input,
        notification: {
          id: "run-1",
          title: "Rex replied",
          data: {
            url: "/chats/c1?run=run-1",
            chatId: "c1",
            replyChatId: "c1",
            replyTeammateId: "b1",
          },
        },
      },
    }) as unknown as Event;

  it("sends what you typed to the teammate, then says it was sent", async () => {
    send.mockResolvedValue({ id: "m1" });
    await handleNotificationEvent(reply("Book the 9am one"));
    expect(send).toHaveBeenCalledWith({
      clientId: "11111111-1111-4111-8111-111111111111",
      chatId: "c1",
      text: "Book the 9am one",
      attachments: [],
      mentions: ["b1"],
    });
    expect(display).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "run-1",
        title: "Reply sent",
        body: "Book the 9am one",
        // The confirmation has no Reply of its own.
        data: { url: "/chats/c1?run=run-1", chatId: "c1" },
      }),
    );
  });

  it("queues a reply after the messages you haven't sent in its chat, instead of sending it first", async () => {
    outbox.items = [
      { chatId: "c1", userId: "u1" },
      { chatId: "c1", userId: "u1" },
      { chatId: "c2", userId: "u1" },
    ];
    await handleNotificationEvent(reply(" Book it "));
    expect(send).not.toHaveBeenCalled();
    expect(outbox.enqueue).toHaveBeenCalledWith({
      userId: "u1",
      chatId: "c1",
      text: "Book it",
      mentions: ["b1"],
      attachments: [],
      files: [],
    });
    expect(display).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "run-1",
        title: "Reply queued after the 2 messages you haven't sent yet",
        body: "Book it",
      }),
    );
  });

  it("sends a reply at once while the app is closed, or behind a refused message", async () => {
    send.mockResolvedValue({ id: "m1" });
    outbox.items = [{ chatId: "c1", userId: "u1" }];
    // Nothing would send it until the app opens.
    outbox.active = false;
    await handleNotificationEvent(reply("Book it"));
    // A refused message holds the chat until you act in the app.
    outbox.active = true;
    outbox.items = [{ chatId: "c1", userId: "u1", failed: true }];
    await handleNotificationEvent(reply("Book it"));
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("sends a reply at once when nothing is waiting in its chat", async () => {
    outbox.items = [{ chatId: "c2", userId: "u1" }];
    send.mockResolvedValue({ id: "m1" });
    await handleNotificationEvent(reply("Book it"));
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  });

  /** The notification an unsent reply leaves: all of it, until you dismiss it. */
  const unsent = (text: string, url = "/chats/c1?run=run-1") => ({
    id: unsentReplyId("run-1", text),
    title: "Your reply wasn't sent",
    body: text,
    data: { url, chatId: "c1", unsentReply: "true" },
    android: expect.objectContaining({
      autoCancel: false,
      style: { type: 1, text },
    }),
  });

  it("shows all of a reply that couldn't be sent, and keeps it until you dismiss it", async () => {
    send.mockRejectedValue(new Error("offline"));
    const long = "Book the 9am one, and the hotel near the venue. ".repeat(8).trim();
    await handleNotificationEvent(reply(long));
    const shown = display.mock.calls[0]![0];
    expect(shown).toMatchObject(unsent(long));
    expect(shown.android.timeoutAfter).toBeUndefined();
    // Nothing else keeps it, so it doesn't say it's saved.
    expect(JSON.stringify(shown)).not.toMatch(/saved/i);
  });

  it("keeps a reply typed on a build the server refuses, and says which side to update", async () => {
    send.mockRejectedValue(olderBuild());
    await handleNotificationEvent(reply("Book the 9am one"));
    const shown = display.mock.calls[0]![0];
    expect(shown).toMatchObject({
      ...unsent("Book the 9am one"),
      title: "Your reply wasn't sent: update the app",
    });
    expect(shown.android.timeoutAfter).toBeUndefined();
    // Nothing went into the outbox for a server that would refuse it.
    expect(outbox.enqueue).not.toHaveBeenCalled();

    display.mockClear();
    send.mockRejectedValue(newerBuild());
    await handleNotificationEvent(reply("Book the 10am one"));
    expect(display.mock.calls[0]![0]).toMatchObject({
      ...unsent("Book the 10am one"),
      title: "Your reply wasn't sent: the server is behind",
    });
  });

  it("opens the chat, not the page, when a reply to a page's notification isn't sent", async () => {
    send.mockRejectedValue(new Error("offline"));
    const event = reply("Book it");
    event.detail.notification!.data!.url = "/pages/p1";
    await handleNotificationEvent(event);
    expect(display.mock.calls[0]![0]).toMatchObject(unsent("Book it", "/chats/c1"));
  });

  it("sends nothing when the notification doesn't say who it's from", async () => {
    // Without a mention a group's lead would answer instead of the teammate who wrote.
    const event = reply("Book it");
    delete (event.detail.notification!.data as Record<string, unknown>).replyTeammateId;
    await handleNotificationEvent(event);
    expect(send).not.toHaveBeenCalled();
    expect(display.mock.calls[0]![0]).toMatchObject(unsent("Book it"));
  });

  it("keeps an unsent reply when a later push about the same run arrives, or is dismissed", async () => {
    // Replied offline to a message while its run went on.
    tray.set("run-1", { id: "run-1", title: "Rex" });
    send.mockRejectedValue(new Error("offline"));
    await handleNotificationEvent(reply("Book it"));
    const kept = [...tray.values()].find((shown) => shown.title === "Your reply wasn't sent")!;
    expect(kept.id).not.toBe("run-1");
    // The notification replied to goes; the reply has a notification of its own.
    expect([...tray.keys()]).toEqual([kept.id]);

    // The run finishes: its push reuses the run's id.
    await handlePushData({
      type: "notification",
      tag: "run-1",
      kind: "run_finished",
      title: "Rex finished",
      body: "Done",
      chatId: "c1",
      teammateId: "b1",
      url: "/chats/c1?run=run-1",
    });
    await handlePushData({ type: "dismiss", tag: "run-1" });
    expect(tray.get(kept.id)).toMatchObject({ body: "Book it" });

    // No push can reach it, even one with its id.
    await handlePushData({ type: "dismiss", tag: kept.id });
    await handlePushData({ type: "notification", tag: kept.id, kind: "run_finished", title: "x" });
    expect(tray.get(kept.id)).toMatchObject({ title: "Your reply wasn't sent", body: "Book it" });
  });

  it("shows the same reply failing again once, and each different reply", async () => {
    send.mockRejectedValue(new Error("offline"));
    await handleNotificationEvent(reply("Book it"));
    await handleNotificationEvent(reply("Book it "));
    expect(tray.size).toBe(1);
    await handleNotificationEvent(reply("Book the 9am one"));
    expect([...tray.values()].map((shown) => shown.body).sort()).toEqual([
      "Book it",
      "Book the 9am one",
    ]);
  });

  it("sends nothing for an empty reply", async () => {
    await handleNotificationEvent(reply("   "));
    expect(send).not.toHaveBeenCalled();
  });
});
