import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { clip, sentence } from "./speech";

/**
 * What the write tools answer, and the words for it. ChatGPT hands work to teammates, answers
 * them, stops runs and decides approvals; each answer says what happened and what to do next.
 */

/**
 * The message id a ChatGPT request becomes: the same `requestId` for the same tool is always the
 * same message, so a retried call never sends twice. ChatGPT picks the `requestId`, any string,
 * so it is hashed into the UUID open-bot keys messages by.
 */
export function requestClientId(tool: string, requestId: string): string {
  const hex = createHash("sha256").update(`chatgpt:${tool}:${requestId.trim()}`).digest("hex");
  // A version 8 (custom) UUID with the RFC 9562 variant.
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const requestIdInput = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe(
    "A new id you make up for this request, like a UUID. Calling again with the same requestId and the same words is safe: it is sent once.",
  );

const who = z.object({ id: z.string(), name: z.string() });
const where = z.object({ id: z.string(), name: z.string() });

export const sentSchema = z.object({
  runId: z
    .string()
    .nullable()
    .describe(
      "The run doing it: pass it to get_run or stop_run. Null while it is being queued; teammate_status shows it in a moment.",
    ),
  joinedRun: z
    .boolean()
    .describe("The teammate was already working in that chat and took it into that run."),
  teammate: who,
  routedByLead: z.boolean().describe("No teammate was named, so the lead got it to pass on."),
  chat: where,
  url: z.string().describe("The chat in open-bot, for the owner to open signed in."),
});
export type SentFacts = z.infer<typeof sentSchema>;

/** Where a message went and the run it started or joined, as words. */
export function describeSent(facts: SentFacts, what: "work" | "answer"): string {
  const name = facts.teammate.name;
  const to =
    what === "work"
      ? facts.routedByLead
        ? `Sent to ${name}, the lead, to do or hand to the teammate who fits.`
        : `Sent to ${name}.`
      : `Sent your answer to ${name} in ${facts.chat.name}.`;
  const run = !facts.runId
    ? `It starts in a moment; teammate_status for ${name} shows its run.`
    : facts.joinedRun
      ? `${name} was already working in that chat and took it into that run, run id ${facts.runId}.`
      : `Run id ${facts.runId}.`;
  return [to, run].join(" ");
}

export const stoppedSchema = z.object({
  runId: z.string(),
  teammate: who,
  asked: z.string().describe("What the run was asked to do, shortened."),
});
export type StoppedFacts = z.infer<typeof stoppedSchema>;

export function describeStopped(facts: StoppedFacts): string {
  return `Stopped ${facts.teammate.name}'s run ${facts.runId}: ${sentence(facts.asked)} What it did so far stays in the chat.`;
}

export const decidedSchema = z.object({
  approvalId: z.string(),
  decision: z.enum(["approved", "denied"]),
  teammate: who,
  what: z.string().describe("What the teammate asked to do."),
  already: z
    .boolean()
    .describe("It was already decided this way, in open-bot or by an earlier call."),
  noteSent: z.boolean().describe("The note went to the teammate as a message."),
  noteProblem: z
    .string()
    .nullable()
    .describe("Why the note didn't go to the teammate, when it didn't. The decision stands."),
});
export type DecidedFacts = z.infer<typeof decidedSchema>;

export function describeDecided(facts: DecidedFacts): string {
  const { name } = facts.teammate;
  const what = clip(facts.what, 200);
  const outcome = facts.already
    ? `This was already ${facts.decision}: ${sentence(what)}`
    : facts.decision === "approved"
      ? `Approved for ${name}: ${sentence(what)} ${name} goes ahead now.`
      : `Denied for ${name}: ${sentence(what)} ${name} won't do it.`;
  const note = facts.noteSent
    ? `Your note went to ${name} too.`
    : facts.noteProblem
      ? `Your note didn't go to ${name}: ${facts.noteProblem}`
      : "";
  return [outcome, note].filter(Boolean).join(" ");
}
