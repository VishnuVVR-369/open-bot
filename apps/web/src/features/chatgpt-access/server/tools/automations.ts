import "server-only";
import type { ScheduleView, TriggerView } from "@open-bot/api";
import {
  describeCron,
  describeGmailQuery,
  describeInterval,
  describeLead,
  triggerKindSchema,
} from "@open-bot/domain";
import { z } from "zod";
import {
  andMore,
  bounded,
  clip,
  count,
  link,
  oneLine,
  sentence,
  type Speech,
  when,
} from "./speech";

const MAX_AUTOMATIONS = 15;

export const AUTOMATION_KINDS = ["schedule", ...triggerKindSchema.options] as const;
export type AutomationKind = (typeof AUTOMATION_KINDS)[number];

export const automationsSchema = z.object({
  automations: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(AUTOMATION_KINDS),
      teammate: z.string(),
      teammateId: z.string(),
      title: z.string(),
      what: z.string().describe("What the teammate is told to do, shortened."),
      when: z.string().describe("When it runs, in words."),
      enabled: z.boolean(),
      nextAt: z.string().nullable().describe("The next run, or the watch's next check."),
      lastAt: z.string().nullable().describe("When it last started a run."),
      problem: z.string().nullable().describe("Why its last check failed, if it did."),
    }),
  ),
  more: z.number(),
});
export type AutomationsFacts = z.infer<typeof automationsSchema>;
type Automation = AutomationsFacts["automations"][number];

const CALENDAR_FILTERS: Record<string, string> = {
  all: "every event",
  guests: "events with other people",
};

/** When a schedule runs: "Every day at 8:00 AM", in its own time zone when that isn't yours. */
function scheduleWhen(schedule: ScheduleView, speech: Pick<Speech, "now" | "timeZone">): string {
  if (schedule.kind === "once")
    return schedule.runAt ? `Once, ${when(schedule.runAt, speech)}` : "Once";
  const words = schedule.cron ? describeCron(schedule.cron) : "On a schedule";
  return sameClock(schedule.timezone, speech.timeZone, speech.now)
    ? words
    : `${words}, ${schedule.timezone} time`;
}

/** Whether two time zones read the same now ("Asia/Calcutta" and "Asia/Kolkata" do). */
function sameClock(a: string, b: string, now: Date): boolean {
  if (a === b) return true;
  try {
    const offset = (timeZone: string) =>
      new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
        .formatToParts(now)
        .find((part) => part.type === "timeZoneName")?.value;
    return offset(a) === offset(b);
  } catch {
    return false;
  }
}

/** What wakes a trigger's teammate, in words. A webhook's URL is a secret, so it isn't said. */
function triggerWhen(trigger: TriggerView): string {
  const account = trigger.account ? ` in ${trigger.account}` : "";
  switch (trigger.kind) {
    case "watch": {
      const every = trigger.intervalMinutes
        ? describeInterval(trigger.intervalMinutes)
        : "Now and then";
      const lookFor = trigger.lookFor?.trim() ? `, looking for "${oneLine(trigger.lookFor)}"` : "";
      return `${every} it checks ${trigger.url ?? "a page"}${lookFor}`;
    }
    case "webhook":
      return "When a service calls its webhook";
    case "gmail":
      return `On ${describeGmailQuery(trigger.query)}${account}`;
    case "calendar":
      return `${describeLead(trigger.leadMinutes ?? 0)} ${CALENDAR_FILTERS[trigger.query ?? "all"] ?? "every event"}${account}`;
  }
}

/** Sooner first, and what has no next time last. */
function soonest(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return Date.parse(a) - Date.parse(b);
}

/** Every automation, or one teammate's: turned on first, soonest next first. */
export function automationsOf(
  schedules: readonly ScheduleView[],
  triggers: readonly TriggerView[],
  teammates: readonly { id: string; name: string }[],
  only: string | null,
  speech: Pick<Speech, "now" | "timeZone">,
): AutomationsFacts {
  const name = (id: string) =>
    teammates.find((teammate) => teammate.id === id)?.name ?? "A teammate";
  const all: Automation[] = [
    ...schedules.map((schedule) => ({
      id: schedule.id,
      kind: "schedule" as const,
      teammate: name(schedule.teammateId),
      teammateId: schedule.teammateId,
      title: oneLine(schedule.title),
      what: clip(schedule.prompt, 160),
      when: scheduleWhen(schedule, speech),
      enabled: schedule.enabled,
      nextAt: schedule.enabled ? schedule.nextRunAt : null,
      lastAt: schedule.lastRunAt,
      problem: null,
    })),
    ...triggers.map((trigger) => ({
      id: trigger.id,
      kind: trigger.kind,
      teammate: name(trigger.teammateId),
      teammateId: trigger.teammateId,
      title: oneLine(trigger.title),
      what: clip(trigger.prompt, 160),
      when: triggerWhen(trigger),
      enabled: trigger.enabled,
      nextAt: trigger.enabled && trigger.kind === "watch" ? trigger.nextCheckAt : null,
      lastAt: trigger.lastFiredAt,
      problem: trigger.lastError ? clip(trigger.lastError, 160) : null,
    })),
  ];
  const sorted = all
    .filter((automation) => only === null || automation.teammateId === only)
    .sort(
      (a, b) =>
        Number(b.enabled) - Number(a.enabled) ||
        soonest(a.nextAt, b.nextAt) ||
        a.teammate.localeCompare(b.teammate),
    );
  const { shown, more } = bounded(sorted, MAX_AUTOMATIONS);
  return { automations: shown, more };
}

/** The automations, as text to say. */
export function describeAutomations(
  facts: AutomationsFacts,
  speech: Speech,
  teammate: string | null,
): string {
  const whose = teammate ? `${teammate} has` : "Your teammates have";
  if (!facts.automations.length) return `${whose} no automations.`;
  const total = facts.automations.length + facts.more;
  const lines = facts.automations.map((automation) => {
    const off = automation.enabled ? "" : " (turned off)";
    const next = automation.nextAt
      ? ` Next ${automation.kind === "watch" ? "check" : "run"} ${
          new Date(automation.nextAt) <= speech.now ? "due now" : when(automation.nextAt, speech)
        }.`
      : "";
    const last = automation.lastAt ? ` Last started ${when(automation.lastAt, speech)}.` : "";
    const problem = automation.problem
      ? ` Its last check failed: ${sentence(automation.problem)}`
      : "";
    return `${automation.teammate}: ${sentence(automation.title).replace(/\.$/, "")}${off}. ${sentence(automation.when)}${next}${last}${problem}`;
  });
  return [
    `${whose} ${count(total, "automation")}${total > 1 ? ", turned on first and soonest first" : ""}.`,
    ...lines,
    andMore(facts.more, "automation"),
    `See them all in open-bot: ${link(speech, "/automations")}`,
  ]
    .filter(Boolean)
    .join("\n");
}
