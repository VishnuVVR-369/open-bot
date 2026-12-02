import { ALWAYS_REFRESHED, APP_EVENT_REFRESHES, SNAPSHOT_FREE_EVENTS } from "@open-bot/api";
import { appEventSchema } from "@open-bot/domain";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { keysForAppEvent, keysForPush, queryKeys } from "./query";

/** Which of `watched` these keys make stale. */
async function invalidated(
  keys: readonly (readonly unknown[])[],
  watched: readonly (readonly unknown[])[],
) {
  const client = new QueryClient();
  for (const key of watched) client.setQueryData(key, { present: true });
  await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })));
  const result = watched.filter((key) => client.getQueryState(key)?.isInvalidated);
  client.clear();
  return result;
}

const eventTypes = appEventSchema.options.map((option) => option.shape.type.value);

describe("what an app event refreshes", () => {
  it.each(eventTypes)("honors every shared procedure and snapshot path for %s", (type) => {
    // Includes procedures mobile doesn't query yet: adding a read needs no second event map.
    const snapshots = SNAPSHOT_FREE_EVENTS.has(type) ? [] : ALWAYS_REFRESHED;
    for (const path of [...snapshots, ...APP_EVENT_REFRESHES[type]])
      expect(keysForAppEvent(type)).toContainEqual(path);
  });

  it("leaves the snapshots alone for model logs, which are announced every few seconds", () => {
    for (const path of ALWAYS_REFRESHED)
      expect(keysForAppEvent("modelLogs")).not.toContainEqual(path);
  });

  it("refreshes the reads that embed what changed", async () => {
    const chat = queryKeys.chat("a");
    // An approval shows in its chat and on its teammate; a teammate's name in the approval rules.
    expect(await invalidated(keysForAppEvent("approvals"), [chat, queryKeys.teammates])).toEqual([
      chat,
      queryKeys.teammates,
    ]);
    expect(await invalidated(keysForAppEvent("teammates"), [queryKeys.approvalRules])).toEqual([
      queryKeys.approvalRules,
    ]);
    // A screen's state shows on its teammate.
    for (const type of ["computer", "lease", "takeovers"])
      expect(await invalidated(keysForAppEvent(type), [queryKeys.teammates]), type).toEqual([
        queryKeys.teammates,
      ]);
  });

  // The phone's own keys, so renaming one without its event shows here, not as a stale screen.
  it.each([
    ["chats", [queryKeys.chats, queryKeys.chat("a"), queryKeys.chat("b")]],
    // A run starting or finishing shows in each automation's history.
    ["chats", [queryKeys.scheduleRuns("a"), queryKeys.triggerRuns("a")]],
    ["schedules", [queryKeys.schedules, queryKeys.scheduleRuns("a")]],
    ["triggers", [queryKeys.triggers, queryKeys.triggerRuns("a")]],
    ["tasks", [queryKeys.tasks, queryKeys.task("a")]],
    [
      "memory",
      [
        queryKeys.memories("a", ""),
        queryKeys.memories(null, "berlin"),
        queryKeys.memory("a"),
        queryKeys.memoryHistory("a"),
        queryKeys.runMemory("a"),
      ],
    ],
    ["lessons", [queryKeys.lessons("a")]],
    ["teammates", [queryKeys.teammates, queryKeys.areas, queryKeys.chats]],
    ["teammates", [queryKeys.proposal("a"), queryKeys.teammateProfile("a")]],
    ["vault", [queryKeys.vault]],
    ["purchases", [queryKeys.spending("a"), queryKeys.spending("b")]],
    ["notification", [queryKeys.notifications]],
    ["pages", [queryKeys.pages, queryKeys.page("a"), queryKeys.page("b")]],
    ["computer", [queryKeys.screens, queryKeys.egress, queryKeys.egressDevices]],
  ] as const)("refreshes the phone's own reads for %s", async (type, keys) => {
    expect(await invalidated(keysForAppEvent(type), keys)).toEqual(keys);
  });

  it("refreshes home for every event but model logs, an event it doesn't know included", async () => {
    const home = [[...queryKeys.home, null]] as const;
    for (const type of [...eventTypes.filter((type) => type !== "modelLogs"), "future-event"])
      expect(await invalidated(keysForAppEvent(type), home), type).toEqual(home);
    expect(await invalidated(keysForAppEvent("modelLogs"), home)).toEqual([]);
  });

  it.each(eventTypes)("never reloads a signed page link for %s", async (type) => {
    const link = queryKeys.pageLink("a", "dark");
    expect(await invalidated(keysForAppEvent(type), [link])).toEqual([]);
  });
});

describe("what a push refreshes", () => {
  const watched = [
    [...queryKeys.home, null],
    queryKeys.notifications,
    queryKeys.screens,
    queryKeys.approvals,
    queryKeys.approval("a"),
    queryKeys.approval("b"),
    queryKeys.chats,
    queryKeys.chat("a"),
    queryKeys.chat("b"),
    queryKeys.teammates,
    queryKeys.pages,
    queryKeys.page("a"),
    queryKeys.pageLink("a", "dark"),
    queryKeys.tasks,
  ] as const;
  const [
    home,
    notifications,
    screens,
    approvals,
    approval,
    ,
    chats,
    chat,
    ,
    teammates,
    pages,
    page,
  ] = watched;

  it("refreshes home for any push, and the notifications and screens for a notification", async () => {
    expect(await invalidated(keysForPush({ type: "dismiss" }), watched)).toEqual([home]);
    expect(await invalidated(keysForPush({ type: "notification" }), watched)).toEqual([
      home,
      notifications,
      screens,
    ]);
  });

  it("refreshes exactly the approval, chat and page a push is about", async () => {
    expect(
      await invalidated(keysForPush({ type: "run-progress", approvalId: "a" }), watched),
    ).toEqual([home, approvals, approval]);
    expect(await invalidated(keysForPush({ type: "run-progress", chatId: "a" }), watched)).toEqual([
      home,
      chats,
      chat,
      teammates,
    ]);
    // The list and any open page.
    expect(await invalidated(keysForPush({ type: "run-progress", pageId: "a" }), watched)).toEqual([
      home,
      pages,
      page,
    ]);
  });
});
