import type { RunView } from "@open-bot/api";
import type { TimelineItem } from "@open-bot/domain";
import { describe, expect, it } from "vitest";
import type { RunRecord } from "@/features/chat/server";
import { describeRun, type RunChat, runFacts } from "./run";
import { describeTeammateStatus, teammateStatusOf } from "./teammate-status";

const speech = {
  now: new Date("2026-12-06T09:00:00Z"),
  timeZone: "Europe/Berlin",
  appUrl: "https://openbot.test",
};
const TEAMMATES = [
  { id: "t-scout", name: "Scout" },
  { id: "t-atlas", name: "Atlas" },
];
const CHAT: RunChat = { kind: "direct", title: "Book the Lisbon flights", main: false };
const at = "2026-12-06T08:00:00Z";
const base = { status: "completed" as const, startedAt: at };

function record(
  status: RunView["timeline"]["status"],
  items: TimelineItem[],
  overrides: Partial<RunView> = {},
  extra: Partial<RunRecord> = {},
): RunRecord {
  return {
    chatId: "c1",
    prompt: "Find flights to Lisbon under 300 euros",
    message: "Find flights to Lisbon under 300 euros",
    error: null,
    ...extra,
    view: {
      id: "r1",
      lane: "chat",
      teammateId: "t-scout",
      trigger: "user",
      messageId: "m1",
      parentRunId: null,
      fromTeammateId: null,
      authMode: null,
      scheduleTitle: null,
      triggerTitle: null,
      automationPrompt: null,
      rating: null,
      usage: null,
      createdAt: "2026-12-06T07:55:00Z",
      startedAt: "2026-12-06T07:56:00Z",
      completedAt: status === "completed" || status === "failed" ? "2026-12-06T08:00:00Z" : null,
      timeline: { status, items, ...(status === "waiting" ? { waitingFor: "approval" } : {}) },
      ...overrides,
    },
  };
}

const place = { teammates: TEAMMATES, chat: CHAT };

const finished: TimelineItem[] = [
  { id: "n1", kind: "message", phase: "commentary", text: "Looking at three airlines.", ...base },
  {
    id: "f1",
    kind: "file_change",
    changes: [
      { path: "/home/agent/shared/flights.md", change: "add", diff: "" },
      { path: "/home/agent/shared/draft.md", change: "add", diff: "" },
      { path: "/home/agent/.codex/config.toml", change: "update", diff: "" },
      { path: "/tmp/scratch.txt", change: "add", diff: "" },
    ],
    ...base,
  },
  {
    id: "f2",
    kind: "file_change",
    changes: [{ path: "/home/agent/shared/draft.md", change: "delete", diff: "" }],
    ...base,
  },
  {
    id: "p1",
    kind: "page",
    pageId: "pg1",
    versionId: "v1",
    version: 1,
    title: "Lisbon flights",
    summary: "",
    ...base,
  },
  {
    id: "p2",
    kind: "page",
    pageId: "pg1",
    versionId: "v2",
    version: 2,
    title: "Lisbon flights, cheapest first",
    summary: "",
    ...base,
  },
  {
    id: "m2",
    kind: "message",
    phase: "final",
    text: "## Found 3 flights\n\n**TAP** at 210 euros is the cheapest.",
    ...base,
  },
];

describe("get_run's words", () => {
  it("says what a finished run was asked, how it ended, its reply, and what it made, with links", () => {
    const run = runFacts(record("completed", finished), place, speech, { replyChars: 2_000 });
    expect(run).toMatchObject({
      teammate: "Scout",
      chat: { id: "c1", name: "Book the Lisbon flights" },
      status: "completed",
      reply: "Found 3 flights. TAP at 210 euros is the cheapest.",
      // The newest version's title, once; the deleted draft, Codex's folder and /tmp left out.
      pages: [
        {
          id: "pg1",
          title: "Lisbon flights, cheapest first",
          url: "https://openbot.test/pages/pg1",
        },
      ],
      files: [
        {
          path: "/home/agent/shared/flights.md",
          url: "https://openbot.test/api/files/download?path=%2Fhome%2Fagent%2Fshared%2Fflights.md&inline=1",
        },
      ],
      url: "https://openbot.test/chats/c1#run-r1",
    });
    expect(describeRun(run, speech)).toMatchInlineSnapshot(`
      "Scout's run in Book the Lisbon flights, asked today at 8:55 AM: Find flights to Lisbon under 300 euros.
      It finished today at 9:00 AM after 4 minutes.
      Reply: Found 3 flights. TAP at 210 euros is the cheapest.
      Pages it published: Lisbon flights, cheapest first, https://openbot.test/pages/pg1.
      Files it saved: flights.md, https://openbot.test/api/files/download?path=%2Fhome%2Fagent%2Fshared%2Fflights.md&inline=1.
      Open it in open-bot: https://openbot.test/chats/c1#run-r1"
    `);
  });

  it("says how far along a run that's working is", () => {
    const items: TimelineItem[] = [
      {
        id: "plan",
        kind: "plan",
        steps: [
          { step: "Search airlines", status: "completed" },
          { step: "compare prices", status: "inProgress" },
          { step: "Write it up", status: "pending" },
        ],
        ...base,
      },
      { id: "n1", kind: "message", phase: "commentary", text: "TAP looks cheapest.", ...base },
      { id: "w1", kind: "web_search", query: "TAP Lisbon fares", status: "running", startedAt: at },
    ];
    const run = runFacts(record("running", items), place, speech, { replyChars: 300 });
    expect(run.plan).toEqual({ done: 1, total: 3, current: "compare prices" });
    expect(describeRun(run, speech).split("\n").slice(1, 3)).toEqual([
      "It started today at 8:56 AM and is still working. It is on step 2 of 3: Compare prices. Right now: Searching for “TAP Lisbon fares”.",
      "Latest note: TAP looks cheapest.",
    ]);
  });

  it("says what a waiting, failed or stopped run is about", () => {
    const approval: TimelineItem = {
      id: "a1",
      kind: "approval",
      approvalId: "ap1",
      title: "Buy the TAP ticket",
      detail: "",
      decision: "pending",
      status: "running",
      startedAt: at,
    };
    const waiting = runFacts(record("waiting", [approval]), place, speech, { replyChars: 300 });
    expect(waiting).toMatchObject({ waitingFor: "approval", waitingOn: "Buy the TAP ticket" });
    expect(describeRun(waiting, speech)).toContain(
      "It is waiting for the owner's approval: Buy the TAP ticket. Use list_approvals to see it.",
    );

    const failed = runFacts(
      record("failed", [], {}, { error: "The site refused the search. Try again in a minute." }),
      place,
      speech,
      { replyChars: 300 },
    );
    expect(describeRun(failed, speech)).toContain(
      "It failed today at 9:00 AM. The site refused the search.",
    );
  });

  it("names what an automation asked, and the teammate's main chat", () => {
    const run = runFacts(
      record(
        "completed",
        [],
        { trigger: "schedule", scheduleTitle: "Morning news", automationPrompt: "Check the news" },
        { message: null },
      ),
      { teammates: TEAMMATES, chat: { kind: "direct", title: "Scout", main: true } },
      speech,
      { replyChars: 300 },
    );
    expect(run.asked).toBe("Morning news: Check the news");
    expect(run.chat.name).toBe("their main chat");
  });
});

describe("teammate_status's words", () => {
  const member = {
    id: "t-scout",
    name: "Scout",
    area: null,
    job: "Researcher",
    lead: false,
    state: "working" as const,
    status: "Working",
  };

  it("says what a teammate is on, what waits its turn, and its last result", () => {
    const current = runFacts(
      record("running", [
        { id: "n1", kind: "message", phase: "commentary", text: "Two airlines left.", ...base },
      ]),
      place,
      speech,
      { replyChars: 300 },
    );
    const queued = [1, 2, 3].map((n) =>
      runFacts(
        record("queued", [], { id: `q${n}` }, { message: `Task number ${n}` }),
        place,
        speech,
        { replyChars: 300 },
      ),
    );
    const last = runFacts(record("completed", finished, { id: "r0" }), place, speech, {
      replyChars: 400,
    });
    const status = teammateStatusOf(member, "online", { current, queued, queuedTotal: 5, last });
    expect(status.queued).toHaveLength(3);
    expect(status.moreQueued).toBe(2);
    expect(describeTeammateStatus(status, speech)).toMatchInlineSnapshot(`
      "Scout: Working.
      Now on: Find flights to Lisbon under 300 euros. In Book the Lisbon flights. It started today at 8:56 AM and is still working.
      Latest note: Two airlines left.
      Run id r1.
      5 runs waiting their turn: Task number 1, run id q1. Task number 2, run id q2. Task number 3, run id q3. And 2 more runs.
      Last result: Find flights to Lisbon under 300 euros. It finished today at 9:00 AM after 4 minutes. Reply: Found 3 flights. TAP at 210 euros is the cheapest. Run id r0."
    `);
  });

  it("says when a teammate has done nothing yet, and when its work is paused", () => {
    const idle = teammateStatusOf({ ...member, state: "idle", status: "Idle" }, "online", {
      current: null,
      queued: [],
      last: null,
    });
    expect(describeTeammateStatus(idle, speech)).toBe(
      "Scout: Idle.\nNothing in progress.\nScout hasn't finished any work yet.",
    );
    const current = runFacts(record("running", []), place, speech, { replyChars: 300 });
    const paused = teammateStatusOf(
      { ...member, state: "paused", status: "Paused while the computer is offline" },
      "offline",
      { current, queued: [], last: null },
    );
    expect(describeTeammateStatus(paused, speech)).toContain(
      "The computer is offline, so this work is paused until it is back.",
    );
  });
});
