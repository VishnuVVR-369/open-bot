import type { ApprovalView, ScheduleView, TriggerView } from "@open-bot/api";
import { describe, expect, it } from "vitest";
import type { SearchResultView } from "@/lib/types";
import { approvalsOf, describeApprovals } from "./approvals";
import { automationsOf, describeAutomations } from "./automations";
import { describeHistory, historyOf } from "./history";

const speech = {
  now: new Date("2026-12-06T09:00:00Z"),
  timeZone: "Europe/Berlin",
  appUrl: "https://openbot.test",
};
const TEAMMATES = [
  { id: "t-scout", name: "Scout" },
  { id: "t-sage", name: "Sage" },
];

function approval(id: string, overrides: Partial<ApprovalView> = {}): ApprovalView {
  return {
    id,
    runId: `run-${id}`,
    teammateId: "t-scout",
    chatId: "c1",
    kind: "command",
    subject: null,
    askEveryTime: false,
    title: "Run `npm publish`",
    detail: "To release **version 2**.",
    preview: null,
    status: "pending",
    createdAt: "2026-12-06T08:50:00Z",
    decidedAt: null,
    ...overrides,
  };
}

describe("list_approvals's words", () => {
  it("lists what waits on the owner, oldest first, with ids to decide them by", () => {
    const facts = approvalsOf(
      [
        approval("a2", {
          kind: "purchase",
          teammateId: "t-sage",
          title: "Buy a ticket",
          detail: "",
        }),
        approval("a1", { createdAt: "2026-12-06T07:00:00Z" }),
        approval("done", { status: "approved" }),
      ],
      TEAMMATES,
      speech,
    );
    expect(facts.approvals.map((entry) => entry.id)).toEqual(["a1", "a2"]);
    expect(facts.approvals[0]).toMatchObject({
      kind: "command",
      teammate: "Scout",
      what: "Run npm publish",
      why: "To release version 2.",
      url: "https://openbot.test/chats/c1#run-run-a1",
    });
    expect(describeApprovals(facts, speech)).toBe(
      [
        "2 approvals are waiting for the owner, oldest first.",
        "Scout wants to run a command: Run npm publish. To release version 2. Asked today at 8:00 AM. Approval id a1.",
        "Sage wants to make a purchase: Buy a ticket. Asked 10 minutes ago. Approval id a2.",
        "The owner can also decide them in open-bot: https://openbot.test/approvals",
      ].join("\n"),
    );
  });

  it("bounds a long list and says nothing waits when nothing does", () => {
    const many = Array.from({ length: 13 }, (_, n) => approval(`a${n}`));
    const facts = approvalsOf(many, TEAMMATES, speech);
    expect(facts.approvals).toHaveLength(10);
    expect(facts.more).toBe(3);
    expect(describeApprovals(facts, speech)).toContain("13 approvals are waiting");
    expect(describeApprovals(facts, speech)).toContain("And 3 more approvals.");
    expect(describeApprovals(approvalsOf([], TEAMMATES, speech), speech)).toBe(
      "Nothing is waiting for the owner's approval.",
    );
  });
});

describe("search_history's words", () => {
  const result = (n: number, from: "you" | "teammate"): SearchResultView => ({
    id: `s${n}`,
    from,
    chatId: "c1",
    runId: from === "teammate" ? `r${n}` : null,
    teammateId: from === "teammate" ? "t-scout" : null,
    excerpt: "…the **Lisbon** flights…",
    createdAt: `2026-12-0${6 - n}T08:00:00Z`,
  });
  const chats = [{ id: "c1", kind: "direct" as const, title: "Trips", main: false }];

  it("says who said what, where and when, with run ids for replies", () => {
    const facts = historyOf(
      "Lisbon",
      [result(0, "teammate"), result(1, "you")],
      8,
      {
        teammates: TEAMMATES,
        chats,
      },
      speech,
    );
    expect(facts.moreMayMatch).toBe(false);
    expect(facts.results[0]).toMatchObject({
      from: "Scout",
      chat: { id: "c1", name: "Trips" },
      runId: "r0",
      url: "https://openbot.test/chats/c1#run-r0",
    });
    expect(describeHistory(facts, speech)).toBe(
      [
        '2 matches for "Lisbon", newest first.',
        'Scout, today at 9:00 AM in Trips: "…the Lisbon flights…" Run id r0.',
        'The owner, yesterday at 9:00 AM in Trips: "…the Lisbon flights…"',
      ].join("\n"),
    );
  });

  it("says when more may match, and when nothing does", () => {
    const facts = historyOf(
      "Lisbon",
      [1, 2, 3].map((n) => result(n, "you")),
      2,
      {
        teammates: TEAMMATES,
        chats,
      },
      speech,
    );
    expect(facts.results).toHaveLength(2);
    expect(facts.moreMayMatch).toBe(true);
    expect(describeHistory(facts, speech)).toContain("search with more specific words");
    expect(
      describeHistory(historyOf("Oslo", [], 8, { teammates: TEAMMATES, chats }, speech), speech),
    ).toBe('Nothing in the open chats mentions "Oslo".');
  });
});

describe("list_automations's words", () => {
  const schedule = (overrides: Partial<ScheduleView> = {}): ScheduleView => ({
    id: "s1",
    teammateId: "t-sage",
    title: "Morning news",
    prompt: "Check the news and tell me what matters.",
    kind: "cron",
    cron: "0 8 * * *",
    runAt: null,
    timezone: "Europe/Berlin",
    enabled: true,
    quiet: false,
    checkIn: false,
    createdBy: "user",
    nextRunAt: "2026-12-07T07:00:00Z",
    lastRunAt: "2026-12-06T07:00:00Z",
    lastRun: null,
    ...overrides,
  });
  const trigger = (overrides: Partial<TriggerView>): TriggerView => ({
    id: "w1",
    teammateId: "t-scout",
    kind: "watch",
    title: "Pricing page",
    prompt: "Tell me when it changes",
    enabled: true,
    createdBy: "user",
    url: "https://example.test/pricing",
    intervalMinutes: 60,
    lookFor: null,
    connectionId: null,
    account: null,
    query: null,
    leadMinutes: null,
    hookPath: "/api/hooks/secret-token",
    nextCheckAt: "2026-12-06T09:20:00Z",
    lastCheckedAt: null,
    lastError: null,
    lastFiredAt: null,
    lastRun: null,
    ...overrides,
  });

  it("says each automation's teammate, when it runs and when next, soonest first", () => {
    const facts = automationsOf(
      [
        schedule(),
        schedule({
          id: "s2",
          title: "Weekly report",
          cron: "0 9 * * 1",
          enabled: false,
          lastRunAt: null,
        }),
        schedule({
          id: "s3",
          title: "Call",
          kind: "once",
          cron: null,
          runAt: "2026-12-06T14:00:00Z",
          nextRunAt: "2026-12-06T14:00:00Z",
          lastRunAt: null,
          timezone: "America/New_York",
        }),
      ],
      [
        trigger({}),
        trigger({ id: "h1", kind: "webhook", title: "Deploys", url: null, nextCheckAt: null }),
        trigger({
          id: "g1",
          kind: "gmail",
          title: "Invoices",
          url: null,
          query: "from:billing",
          account: "owner@example.test",
          nextCheckAt: "2026-12-06T09:01:00Z",
          lastError: "Gmail said no.",
        }),
        trigger({
          id: "k1",
          kind: "calendar",
          title: "Prep",
          url: null,
          query: "guests",
          leadMinutes: 30,
          nextCheckAt: null,
        }),
      ],
      TEAMMATES,
      null,
      speech,
    );
    const text = describeAutomations(facts, speech, null);
    expect(text).toBe(
      [
        "Your teammates have 7 automations, turned on first and soonest first.",
        "Scout: Pricing page. Every hour it checks https://example.test/pricing. Next check in 20 minutes.",
        "Sage: Call. Once, today at 3:00 PM. Next run today at 3:00 PM.",
        "Sage: Morning news. Every day at 8:00 AM. Next run tomorrow at 8:00 AM. Last started today at 8:00 AM.",
        "Scout: Deploys. When a service calls its webhook.",
        "Scout: Invoices. On mail matching “from:billing” in owner@example.test. Its last check failed: Gmail said no.",
        "Scout: Prep. 30 minutes before events with other people.",
        "Sage: Weekly report (turned off). Every Monday at 9:00 AM.",
        "See them all in open-bot: https://openbot.test/automations",
      ].join("\n"),
    );
    // A webhook's address is its secret: it is never told.
    expect(JSON.stringify(facts)).not.toContain("secret-token");
  });

  it("gives one teammate's automations, and says when there are none", () => {
    const facts = automationsOf([schedule()], [trigger({})], TEAMMATES, "t-sage", speech);
    expect(facts.automations.map((entry) => entry.id)).toEqual(["s1"]);
    expect(describeAutomations(facts, speech, "Sage")).toBe(
      "Sage has 1 automation.\nSage: Morning news. Every day at 8:00 AM. Next run tomorrow at 8:00 AM. Last started today at 8:00 AM.\nSee them all in open-bot: https://openbot.test/automations",
    );
    const none = automationsOf([], [], TEAMMATES, null, speech);
    expect(describeAutomations(none, speech, null)).toBe("Your teammates have no automations.");
  });

  it("says an overdue run is due, and a zone that reads like yours as yours", () => {
    const owner = { ...speech, timeZone: "Asia/Kolkata" };
    const facts = automationsOf(
      [schedule({ timezone: "Asia/Calcutta", nextRunAt: "2026-12-06T08:55:00Z" })],
      [],
      TEAMMATES,
      null,
      owner,
    );
    expect(describeAutomations(facts, owner, null)).toContain(
      "Sage: Morning news. Every day at 8:00 AM. Next run due now.",
    );
  });
});
