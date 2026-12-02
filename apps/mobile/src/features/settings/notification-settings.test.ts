import { describe, expect, it } from "vitest";
import type { ChannelId } from "../../push/payload";
import {
  latestReads,
  needsYou,
  notificationSummary,
  offChannels,
  readNotificationAccess,
  turnOnNotifications,
} from "./notification-settings";

const access = (off: ChannelId[], permission = true) => ({ permission, off: new Set(off) });

describe("notifications in Settings", () => {
  it("reads which of the app's channels Android has turned off", () => {
    const off = offChannels([
      { id: "approvals", blocked: true },
      { id: "messages", blocked: false },
      // Another library's channel isn't one of ours.
      { id: "fcm_fallback_notification_channel", blocked: true },
    ]);
    expect([...off]).toEqual(["approvals"]);
  });

  it("says all on, and nothing needs you", () => {
    expect(notificationSummary(access([]))).toEqual({ label: "All on", attention: false });
  });

  it("names one or two channels that are off, in the order Settings lists them", () => {
    expect(notificationSummary(access(["running"]))).toEqual({
      label: "Running work turned off",
      attention: false,
    });
    expect(notificationSummary(access(["running", "approvals"]))).toEqual({
      label: "Approvals and running work turned off",
      attention: true,
    });
  });

  it("counts three or more, and says all of them", () => {
    expect(notificationSummary(access(["messages", "running", "connection"]))).toEqual({
      label: "3 of 5 turned off",
      attention: false,
    });
    expect(
      notificationSummary(access(["approvals", "asking", "messages", "running", "connection"])),
    ).toEqual({ label: "All turned off", attention: true });
  });

  it("puts the app's permission first, whatever the channels say", () => {
    expect(notificationSummary(access([], false))).toEqual({
      label: "Off for open-bot, so approvals and replies don't reach this phone",
      attention: true,
    });
  });

  it("flags only what a teammate waits on", () => {
    expect(notificationSummary(access(["asking"])).attention).toBe(true);
    expect(needsYou("approvals")).toBe(true);
    expect(needsYou("asking")).toBe(true);
    expect(needsYou("messages")).toBe(false);
  });
});

describe("reading notification access", () => {
  it("makes the channels before reading them, so a new one isn't missing", async () => {
    const calls: string[] = [];
    const access = await readNotificationAccess({
      ensureChannels: async () => void calls.push("ensure"),
      permitted: async () => (calls.push("permitted"), true),
      channels: async () => (calls.push("channels"), [{ id: "running", blocked: true }]),
    });
    expect(calls[0]).toBe("ensure");
    expect(calls.slice(1).sort()).toEqual(["channels", "permitted"]);
    expect(access.permission).toBe(true);
    expect([...access.off]).toEqual(["running"]);
  });

  it("counts only the latest read, and none once stopped", () => {
    const reads = latestReads();
    const first = reads.start();
    const second = reads.start();
    // The first read comes back after the second began: it's stale.
    expect(reads.isLatest(first)).toBe(false);
    expect(reads.isLatest(second)).toBe(true);
    reads.stop();
    expect(reads.isLatest(second)).toBe(false);
  });
});

describe("turning notifications on", () => {
  it("asks Android first, and stops there when that turned them on", async () => {
    const calls: string[] = [];
    let allowed = false;
    const on = await turnOnNotifications({
      request: async () => {
        calls.push("request");
        allowed = true;
        return "granted";
      },
      permitted: async () => allowed,
      openSettings: async () => void calls.push("settings"),
    });
    expect(on).toBe(true);
    expect(calls).toEqual(["request"]);
  });

  it("opens Android's settings when Android won't ask (it stops after two refusals)", async () => {
    const calls: string[] = [];
    const on = await turnOnNotifications({
      request: async () => (calls.push("request"), "never_ask_again"),
      permitted: async () => false,
      openSettings: async () => void calls.push("settings"),
    });
    expect(on).toBe(false);
    expect(calls).toEqual(["request", "settings"]);
  });

  it("leaves it there when the owner just said no to Android's question", async () => {
    const calls: string[] = [];
    const on = await turnOnNotifications({
      request: async () => (calls.push("request"), "denied"),
      permitted: async () => false,
      openSettings: async () => void calls.push("settings"),
    });
    expect(on).toBe(false);
    expect(calls).toEqual(["request"]);
  });
});
