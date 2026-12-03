import { describe, expect, it } from "vitest";
import {
  isOnScreen,
  outcomeText,
  parsePushData,
  planNotification,
  isUnsentReplyId,
  replyChatUrl,
  replyQueuedText,
  replyText,
  resultRunId,
  runProgressData,
  unsentReplyId,
} from "./payload";

const approval = {
  type: "notification",
  kind: "approval",
  title: "Rex needs your approval",
  body: "Delete the build folder",
  tag: "a1",
  url: "/approvals/a1",
  chatId: "c1",
  approvalId: "a1",
  approvalNeedsBiometric: "false",
};

describe("phone notifications", () => {
  it("opens the page a teammate published, and can still be replied to", () => {
    const data = parsePushData({
      type: "notification",
      kind: "run_finished",
      title: "Iris finished",
      body: "Published “How Kafka works”",
      tag: "r1",
      url: "/pages/p1",
      teammateId: "b1",
      chatId: "c1",
      runId: "r1",
      pageId: "p1",
    })!;
    expect(data.pageId).toBe("p1");
    expect(planNotification(data)).toMatchObject({
      url: "/pages/p1",
      reply: { chatId: "c1", teammateId: "b1" },
    });
  });

  it("shows nothing for a phone connection wake, which the native service handles", () => {
    const wake = parsePushData({
      type: "egress-needed",
      tag: "egress",
      stage: "wake",
      sentAt: "2026-11-21T10:00:00Z",
    });
    expect(wake?.type).toBe("egress-needed");
    expect(planNotification(wake!)).toBeNull();
  });

  it("opens a screen for takeover actions and keeps code submission in the foreground", () => {
    const asking = planNotification(
      parsePushData({
        type: "notification",
        kind: "takeover_request",
        title: "Rex needs you",
        tag: "t1",
        teammateId: "b1",
        takeoverId: "t1",
      })!,
    );
    expect(asking).toMatchObject({
      channel: "asking",
      url: "/screens/b1?takeover=t1",
      actions: [
        { id: "take-over", title: "Take over", opensApp: true },
        { id: "type-code", title: "Type the code", opensApp: true },
      ],
    });
  });
  it("gives approvals Approve and Deny on the approvals channel", () => {
    const plan = planNotification(parsePushData(approval)!);
    expect(plan).toEqual({
      id: "a1",
      channel: "approvals",
      title: "Rex needs your approval",
      body: "Delete the build folder",
      url: "/approvals/a1",
      approvalId: "a1",
      actions: [
        { id: "approve", title: "Approve", opensApp: false },
        { id: "deny", title: "Deny", opensApp: false },
      ],
    });
  });

  it("makes you open the app to approve a purchase", () => {
    const plan = planNotification(parsePushData({ ...approval, approvalNeedsBiometric: "true" })!);
    expect(plan?.actions).toEqual([{ id: "review", title: "Review", opensApp: true }]);
  });

  it("puts takeover requests and replies on their channels, without buttons", () => {
    const asking = planNotification(
      parsePushData({
        type: "notification",
        kind: "takeover_request",
        title: "Rex needs you",
        tag: "t1",
      })!,
    );
    expect(asking).toMatchObject({ channel: "asking", actions: [], url: "/" });
    const reply = planNotification(
      parsePushData({
        type: "notification",
        kind: "run_finished",
        title: "Rex replied",
        tag: "r1",
      })!,
    );
    expect(reply?.channel).toBe("messages");
    // Without a chat, there's nowhere to reply.
    expect(reply?.actions).toEqual([]);
  });

  it("offers no Reply when it doesn't say which teammate it's from", () => {
    // A reply that mentions nobody goes to a group's lead, not to the teammate who wrote.
    const plan = planNotification(
      parsePushData({
        type: "notification",
        kind: "run_finished",
        title: "Rex replied",
        tag: "r1",
        chatId: "c1",
        url: "/chats/c1?run=r1",
      })!,
    );
    expect(plan?.reply).toBeUndefined();
    expect(plan?.actions).toEqual([]);
    expect(plan?.url).toBe("/chats/c1?run=r1");
  });

  it("lets you reply to a teammate's reply, right from the notification", () => {
    const plan = planNotification(
      parsePushData({
        type: "notification",
        kind: "run_finished",
        title: "Rex replied",
        tag: "r1",
        chatId: "c1",
        teammateId: "b1",
        url: "/chats/c1?run=r1",
      })!,
    );
    expect(plan?.actions).toEqual([
      { id: "reply", title: "Reply", opensApp: false, input: { placeholder: "Reply" } },
    ]);
    expect(plan?.reply).toEqual({ chatId: "c1", teammateId: "b1" });
    const failed = planNotification(
      parsePushData({
        type: "notification",
        kind: "run_failed",
        title: "x",
        tag: "f",
        chatId: "c1",
        teammateId: "b1",
      })!,
    );
    expect(failed?.reply).toEqual({ chatId: "c1", teammateId: "b1" });
    // A teammate's `notify_user`.
    const message = planNotification(
      parsePushData({
        type: "notification",
        kind: "teammate_message",
        title: "x",
        tag: "m",
        chatId: "c1",
        teammateId: "b1",
      })!,
    );
    expect(message?.reply).toEqual({ chatId: "c1", teammateId: "b1" });
    // Approvals and takeovers are decided, not replied to.
    expect(planNotification(parsePushData(approval)!)?.reply).toBeUndefined();
    const asking = planNotification(
      parsePushData({
        type: "notification",
        kind: "takeover_request",
        title: "x",
        tag: "t",
        chatId: "c1",
      })!,
    );
    expect(asking?.actions).toEqual([]);
  });

  it("says whether a reply from a notification was sent, and shows an unsent one in full", () => {
    expect(replyText(true, "Book it")).toEqual({ title: "Reply sent", body: "Book it" });
    const long = "Book the 9am one. ".repeat(20).trim();
    // Not "Open to reply.": nothing else keeps what you typed, so it isn't lost.
    expect(replyText(false, ` ${long} `)).toEqual({ title: "Your reply wasn't sent", body: long });
    // A build the server refuses: the title says which side to update, the body keeps the words.
    expect(replyText(false, long, { app: 3, server: 4 })).toEqual({
      title: "Your reply wasn't sent: update the app",
      body: long,
    });
    expect(replyText(false, long, { app: 5, server: 4 }).title).toBe(
      "Your reply wasn't sent: the server is behind",
    );
    expect(replyText(true, "Book it", { app: 3, server: 4 }).title).toBe("Reply sent");
  });

  it("says a reply waits behind the messages you haven't sent in its chat", () => {
    expect(replyQueuedText(1, " Book it ")).toEqual({
      title: "Reply queued after the message you haven't sent yet",
      body: "Book it",
    });
    expect(replyQueuedText(3, "Book it").title).toBe(
      "Reply queued after the 3 messages you haven't sent yet",
    );
  });

  it("gives an unsent reply a notification id of its own, the same for the same reply", () => {
    const id = unsentReplyId("run-1", "Book it");
    expect(id).not.toBe("run-1");
    expect(isUnsentReplyId(id)).toBe(true);
    expect(isUnsentReplyId("run-1")).toBe(false);
    expect(unsentReplyId("run-1", " Book it\n")).toBe(id);
    expect(unsentReplyId("run-1", "Book it!")).not.toBe(id);
    expect(unsentReplyId("run-2", "Book it")).not.toBe(id);
  });

  it("opens an unsent reply's chat, even from a page's notification", () => {
    expect(replyChatUrl("/chats/c1?run=r1", "c1")).toBe("/chats/c1?run=r1");
    expect(replyChatUrl("/chats/c1", "c1")).toBe("/chats/c1");
    expect(replyChatUrl("/pages/p1", "c1")).toBe("/chats/c1");
    expect(replyChatUrl("/chats/c10", "c1")).toBe("/chats/c1");
    expect(replyChatUrl(undefined, "c1")).toBe("/chats/c1");
  });

  it("ignores malformed messages", () => {
    expect(parsePushData(undefined)).toBeNull();
    expect(parsePushData({ type: "notification" })).toBeNull();
    expect(parsePushData({ type: "nonsense", tag: "x" })).toBeNull();
    expect(planNotification(parsePushData({ type: "dismiss", tag: "a1" })!)).toBeNull();
  });

  it("stays quiet about the chat on screen, but never about approvals", () => {
    const reply = parsePushData({
      type: "notification",
      kind: "run_finished",
      title: "x",
      tag: "r",
      chatId: "c1",
    })!;
    expect(isOnScreen(reply, "c1", true)).toBe(true);
    expect(isOnScreen(reply, "c1", false)).toBe(false);
    expect(isOnScreen(reply, "c2", true)).toBe(false);
    expect(isOnScreen(parsePushData(approval)!, "c1", true)).toBe(false);
  });

  it("says what happened after a button press", () => {
    expect(outcomeText({ kind: "decided", status: "approved" }).title).toBe("Approved");
    expect(outcomeText({ kind: "already", status: "denied" }).title).toBe(
      "Already denied elsewhere",
    );
    expect(outcomeText({ kind: "already", status: "expired" }).title).toBe(
      "This expired before it was decided",
    );
    expect(outcomeText({ kind: "unreachable" })).toEqual({
      title: "Couldn't reach open-bot",
      body: "Open to decide.",
    });
    expect(outcomeText({ kind: "mismatch", mismatch: { app: 3, server: 4 } })).toEqual({
      title: "Not decided: update the app",
      body: "Open to see why.",
    });
    expect(outcomeText({ kind: "mismatch", mismatch: { app: 5, server: 4 } }).title).toBe(
      "Not decided: the server is behind",
    );
  });

  it("hands a run's progress to the native module exactly as FCM would deliver it", () => {
    const raw = {
      type: "run-progress",
      tag: "run-progress:r1",
      runId: "r1",
      runState: "working",
      sentAt: "2026-11-22T10:00:20.000Z",
      startedAt: "2026-11-22T10:00:00.000Z",
      title: "Rex: Book the flight",
      body: "Searching for “flights”",
      url: "/chats/c1?run=r1",
      chatId: "c1",
      teammateId: "t1",
      stepsDone: "1",
      stepsTotal: "3",
    };
    const data = parsePushData(raw)!;
    expect(planNotification(data)).toBeNull();
    expect(runProgressData(data)).toEqual(raw);
    // The end carries only what removes the notification.
    const ended = { type: "run-progress", tag: "run-progress:r1", runId: "r1", runState: "ended" };
    expect(runProgressData(parsePushData({ ...ended, sentAt: raw.sentAt })!)).toEqual({
      ...ended,
      sentAt: raw.sentAt,
    });
    expect(parsePushData({ ...raw, runState: "paused" })!.runState).toBeUndefined();
    expect(runProgressData(parsePushData(approval)!)).toBeNull();
  });

  it("ends a run's progress with its result, but not with what it asks along the way", () => {
    const result = (kind: string) =>
      parsePushData({ type: "notification", kind, title: "x", tag: "r1", runId: "r1" })!;
    expect(resultRunId(result("run_finished"))).toBe("r1");
    expect(resultRunId(result("run_failed"))).toBe("r1");
    expect(resultRunId(result("teammate_message"))).toBeNull();
    expect(resultRunId(parsePushData({ ...approval, runId: "r1" })!)).toBeNull();
  });
});
