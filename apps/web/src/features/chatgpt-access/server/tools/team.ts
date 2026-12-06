import "server-only";
import type { TeammateSummary } from "@open-bot/api";
import type { WorkerStatus } from "@open-bot/api/worker";
import { type Area, STATUS } from "@open-bot/domain";
import { z } from "zod";
import { andList, count, sentence } from "./speech";
import { ToolRefusal } from "./tool";

/**
 * What a teammate is up to, as ChatGPT reads it. Unlike the avatar's light, a teammate with
 * nothing to do is idle even while the computer is offline: only work in progress is paused.
 */
export const TEAMMATE_STATES = [
  "idle",
  "working",
  "up_next",
  "needs_approval",
  "needs_takeover",
  "taken_over",
  "paused",
] as const;
export type TeammateState = (typeof TEAMMATE_STATES)[number];

/**
 * Whether the computer can work: `online`, `asleep` (it sleeps while idle and wakes for the next
 * run, so work isn't held up) or `offline` (the worker is down, or it can't reach the computer).
 */
export const COMPUTER_STATES = ["online", "asleep", "offline"] as const;
export type ComputerState = (typeof COMPUTER_STATES)[number];

/**
 * The computer's state from the worker's status, or `offline` when the worker didn't answer. A
 * computer that failed to wake, or that should be awake but can't be reached, is offline, not
 * asleep: work waiting for it won't start on its own.
 */
export function computerState(status: WorkerStatus | null): ComputerState {
  if (!status) return "offline";
  if (status.computer.online) return "online";
  const lifecycle = status.computer.lifecycle;
  return lifecycle?.enabled && !lifecycle.error && lifecycle.phase !== "awake"
    ? "asleep"
    : "offline";
}

const STATE_WORDS: Record<TeammateState, string> = {
  idle: STATUS.idle,
  working: STATUS.working,
  up_next: STATUS.upNext,
  needs_approval: STATUS.approval,
  needs_takeover: STATUS.takeover,
  taken_over: "You have taken over their screen",
  paused: "Paused while the computer is offline",
};

/** A teammate's state: what waits on the owner first, then what the computer allows. */
export function teammateState(
  teammate: Pick<TeammateSummary, "activeRun">,
  computer: ComputerState,
  takenOver: boolean,
): { state: TeammateState; status: string } {
  const run = teammate.activeRun;
  const state: TeammateState = takenOver
    ? "taken_over"
    : run?.status === "waiting"
      ? run.waitingFor === "takeover"
        ? "needs_takeover"
        : "needs_approval"
      : !run
        ? "idle"
        : computer === "offline"
          ? "paused"
          : run.status === "queued"
            ? "up_next"
            : "working";
  return { state, status: STATE_WORDS[state] };
}

export const teamMemberSchema = z.object({
  id: z.string().describe("Pass it, or the name, as `teammate` to the other tools."),
  name: z.string(),
  area: z.string().nullable().describe("The area of life it's grouped under."),
  job: z.string(),
  lead: z.boolean().describe("The lead answers group chats when nobody is mentioned."),
  state: z.enum(TEAMMATE_STATES),
  status: z.string().describe("The state in the words open-bot shows."),
});
export type TeamMember = z.infer<typeof teamMemberSchema>;

export const teamSchema = z.object({
  teammates: z.array(teamMemberSchema),
  computer: z.enum(COMPUTER_STATES),
});
export type Team = z.infer<typeof teamSchema>;

/** The team as ChatGPT reads it: every teammate with its state. */
export function teamOf(
  team: readonly TeammateSummary[],
  areas: readonly Area[],
  computer: ComputerState,
  takenOver: ReadonlySet<string>,
): Team {
  return {
    computer,
    teammates: team.map((teammate) => ({
      id: teammate.id,
      name: teammate.name,
      area: areas.find((area) => area.id === teammate.areaId)?.name ?? null,
      job: teammate.role.trim(),
      lead: teammate.isLead,
      ...teammateState(teammate, computer, takenOver.has(teammate.id)),
    })),
  };
}

/** What the computer's state means for the team, in a sentence, or nothing when it's working. */
export function computerLine(computer: ComputerState, paused: number): string {
  if (computer !== "offline") return "";
  return paused
    ? `The computer is offline, so ${count(paused, "teammate's work", "teammates' work")} is paused until it is back.`
    : "The computer is offline, so new work waits until it is back.";
}

/** Your teammates, in your order, as text to say. */
export function describeTeam(team: Team): string {
  const { teammates } = team;
  if (!teammates.length) return "You have no teammates yet. You can create one in open-bot.";
  const tally = (states: TeammateState[]) =>
    teammates.filter((member) => states.includes(member.state)).length;
  const working = tally(["working", "up_next"]);
  const waiting = tally(["needs_approval", "needs_takeover"]);
  const summary = [
    `You have ${count(teammates.length, "teammate")}.`,
    working ? `${working} ${working === 1 ? "is" : "are"} working.` : "",
    waiting ? `${waiting} ${waiting === 1 ? "needs" : "need"} you.` : "",
    computerLine(team.computer, tally(["paused"])),
  ].filter(Boolean);
  const lines = teammates.map((member) => {
    const who = `${member.name}${member.lead ? ", the lead" : ""}${member.area ? ` (${member.area})` : ""}`;
    const job = member.job ? `: ${sentence(member.job)}` : ".";
    return `${who}${job} ${member.status}.`;
  });
  return [summary.join(" "), ...lines].join("\n");
}

/** How the dot names a teammate: its id, or its name in any case, with or without an "@". */
function key(text: string) {
  return text.trim().replace(/^@/, "").toLowerCase();
}

/**
 * The teammate ChatGPT means, by id or by name. A name that fits none, or more than one, is a
 * refusal that says who is on the team, so ChatGPT can ask again.
 */
export function findTeammate<T extends { id: string; name: string }>(
  team: readonly T[],
  asked: string,
): T {
  const wanted = key(asked);
  const byId = team.find((member) => member.id === asked.trim());
  if (byId) return byId;
  const named = team.filter((member) => key(member.name) === wanted);
  if (named.length === 1) return named[0]!;
  if (named.length > 1)
    throw new ToolRefusal(
      `${named.length} teammates are called ${named[0]!.name}. Ask again with one of their ids: ${andList(named.map((member) => member.id))}.`,
    );
  if (!team.length) throw new ToolRefusal("The owner has no teammates yet.");
  throw new ToolRefusal(
    `There is no teammate called "${asked.trim()}". The teammates are ${andList(team.map((member) => member.name))}.`,
  );
}
