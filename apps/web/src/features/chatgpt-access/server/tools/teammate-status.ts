import "server-only";
import { z } from "zod";
import { type RunFacts, runSchema, runStanding } from "./run";
import { andMore, bounded, count, sentence, type Speech } from "./speech";
import { COMPUTER_STATES, type ComputerState, teamMemberSchema } from "./team";

/** The queued runs told in full; the rest are counted. */
export const MAX_QUEUED = 3;

export const teammateStatusSchema = z.object({
  teammate: teamMemberSchema,
  computer: z.enum(COMPUTER_STATES),
  current: runSchema.nullable().describe("The run it is on, or waiting in."),
  queued: z.array(runSchema).describe("Runs waiting their turn, oldest first."),
  moreQueued: z.number(),
  last: runSchema.nullable().describe("The last run it finished, failed or was stopped in."),
});
export type TeammateStatusFacts = z.infer<typeof teammateStatusSchema>;

/** Gathers one teammate's runs: the one it is on, the queue, and the last that ended. */
export function teammateStatusOf(
  teammate: TeammateStatusFacts["teammate"],
  computer: ComputerState,
  runs: {
    current: RunFacts | null;
    queued: RunFacts[];
    /** How many runs are queued, when only the first of them were read. */
    queuedTotal?: number;
    last: RunFacts | null;
  },
): TeammateStatusFacts {
  const queued = bounded(runs.queued, MAX_QUEUED);
  return {
    teammate,
    computer,
    current: runs.current,
    queued: queued.shown,
    moreQueued: Math.max(queued.more, (runs.queuedTotal ?? 0) - queued.shown.length),
    last: runs.last,
  };
}

/** One teammate right now, as text to say. */
export function describeTeammateStatus(facts: TeammateStatusFacts, speech: Speech): string {
  const { teammate, current, queued, last } = facts;
  const lines = [`${teammate.name}: ${teammate.status}.`];
  if (current) {
    lines.push(
      `Now on: ${sentence(current.asked)} In ${current.chat.name}. ${runStanding(current, speech)}`,
    );
    if (current.note) lines.push(`Latest note: ${sentence(current.note)}`);
    lines.push(`Run id ${current.id}.`);
  } else if (!queued.length) lines.push("Nothing in progress.");
  const moving = (current && current.status !== "waiting") || queued.length > 0;
  if (facts.computer === "offline" && moving)
    lines.push("The computer is offline, so this work is paused until it is back.");
  if (queued.length) {
    const total = queued.length + facts.moreQueued;
    lines.push(
      `${count(total, "run")} waiting ${total === 1 ? "its" : "their"} turn: ${queued
        .map((run) => `${sentence(run.asked).replace(/\.$/, "")}, run id ${run.id}.`)
        .join(" ")} ${andMore(facts.moreQueued, "run")}`.trim(),
    );
  }
  if (last) {
    lines.push(
      `Last result: ${sentence(last.asked)} ${runStanding(last, speech)}${last.reply ? ` Reply: ${last.reply}` : ""} Run id ${last.id}.`,
    );
  } else if (!current) lines.push(`${teammate.name} hasn't finished any work yet.`);
  return lines.join("\n");
}
