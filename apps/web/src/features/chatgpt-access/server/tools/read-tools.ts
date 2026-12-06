import "server-only";
import { z } from "zod";
import { listApprovals } from "@/features/approvals/server";
import { listSchedules, listTriggers } from "@/features/automations/server";
import { getRuns, listChats, type RunRecord, searchMessages } from "@/features/chat/server";
import { listActiveTakeovers } from "@/features/computer/server";
import { listAreas, listTeammates } from "@/features/teammates/server";
import { workerStatus } from "@/lib/server/worker-status";
import { isUuid } from "@/lib/utils";
import { teammateRunIds } from "../queries";
import { approvalsOf, approvalsSchema, describeApprovals } from "./approvals";
import { automationsOf, automationsSchema, describeAutomations } from "./automations";
import { DEFAULT_RESULTS, describeHistory, historyOf, historySchema, MAX_RESULTS } from "./history";
import { describeRun, type RunChat, runFacts, runSchema } from "./run";
import type { Speech } from "./speech";
import { computerState, describeTeam, findTeammate, teamOf, teamSchema } from "./team";
import {
  describeTeammateStatus,
  MAX_QUEUED,
  teammateStatusOf,
  teammateStatusSchema,
} from "./teammate-status";
import { defineTool, ToolRefusal } from "./tool";

/**
 * The tools ChatGPT reads open-bot with. Each reads through the features' own queries, the same
 * the web app and the phone show, and changes nothing.
 */

/** The team with each teammate's state, as `list_teammates` gives it. */
async function readTeam() {
  const [summaries, areas, status, takeovers] = await Promise.all([
    listTeammates(),
    listAreas(),
    workerStatus(),
    listActiveTakeovers(),
  ]);
  const takenOver = new Set(takeovers.flatMap((takeover) => takeover.screenId ?? []));
  return { summaries, team: teamOf(summaries, areas, computerState(status), takenOver) };
}

/** Every chat by id, helpers' too, for naming where a run is. */
async function readChats(): Promise<Map<string, RunChat & { id: string }>> {
  const chats = await listChats({ helpers: true, previews: false });
  return new Map(chats.map((chat) => [chat.id, chat]));
}

const teammateInput = z
  .string()
  .min(1)
  .max(200)
  .describe("The teammate's name, as the owner says it, or its id from list_teammates.");

const listTeammatesTool = defineTool({
  name: "list_teammates",
  title: "List teammates",
  description:
    "Who is on the owner's team and what each one is doing right now: name, id, area of life, job, whether it is the lead, and its state (idle, working, up next, needs approval, needs the owner to take over its screen, screen taken over by the owner, or paused while the computer is offline). Use it first when the owner asks about their teammates or what is going on.",
  output: teamSchema,
  readOnly: true,
  async run() {
    const { team } = await readTeam();
    return { text: describeTeam(team), structured: team };
  },
});

const teammateStatusTool = defineTool({
  name: "teammate_status",
  title: "Check on a teammate",
  description:
    "What one teammate is doing now: the run it is on and how far along it is (plan steps, current activity, latest note), the runs waiting their turn, and its last result. Use it when the owner asks how a teammate or a piece of work is going, and to check on work you asked for instead of guessing.",
  input: z.object({ teammate: teammateInput }),
  output: teammateStatusSchema,
  readOnly: true,
  async run({ teammate: asked }, speech) {
    const [{ team, summaries }, chats] = await Promise.all([readTeam(), readChats()]);
    const member = findTeammate(team.teammates, asked);
    const ids = await teammateRunIds(member.id);
    const queuedIds = ids.queued.slice(0, MAX_QUEUED);
    const records = await getRuns(
      [ids.current, ...queuedIds, ids.last].filter((id): id is string => id !== null),
    );
    const facts = (id: string | null, replyChars: number) => {
      const record = records.find((entry) => entry.view.id === id);
      return record ? factsOf(record, summaries, chats, speech, replyChars) : null;
    };
    const status = teammateStatusOf(member, team.computer, {
      current: facts(ids.current, 300),
      queued: queuedIds.flatMap((id) => facts(id, 300) ?? []),
      // Runs past the first few are counted, not read.
      queuedTotal: ids.queued.length,
      last: facts(ids.last, 400),
    });
    return { text: describeTeammateStatus(status, speech), structured: status };
  },
});

function factsOf(
  record: RunRecord,
  teammates: readonly { id: string; name: string }[],
  chats: Map<string, RunChat>,
  speech: Speech,
  replyChars: number,
) {
  return runFacts(record, { teammates, chat: chats.get(record.chatId) ?? null }, speech, {
    replyChars,
  });
}

const getRunTool = defineTool({
  name: "get_run",
  title: "Read a run",
  description:
    "One run of a teammate's work in full: what it was asked, where it stands or how it ended, its final reply, and links to the pages and files it made. Use it with a run id from teammate_status, search_history or list_approvals when the owner wants the result or the details.",
  input: z.object({
    runId: z.string().min(1).max(100).describe("The run's id, from another open-bot tool."),
  }),
  output: runSchema,
  readOnly: true,
  async run({ runId }, speech) {
    const id = runId.trim();
    const [record] = isUuid(id) ? await getRuns([id]) : [];
    if (!record)
      throw new ToolRefusal(
        `There is no run with the id ${id}. Use teammate_status or search_history to find the run you mean.`,
      );
    const [teammates, chats] = await Promise.all([listTeammates(), readChats()]);
    const run = factsOf(record, teammates, chats, speech, 2_000);
    return { text: describeRun(run, speech), structured: run };
  },
});

const listApprovalsTool = defineTool({
  name: "list_approvals",
  title: "List approvals",
  description:
    "What teammates are waiting for the owner to approve, oldest first: each approval's id, kind, teammate, what it wants to do and why, and when it asked. Use it when the owner asks what needs them, or when a teammate is waiting on an approval. Tell the owner what is asked; don't assume the answer.",
  output: approvalsSchema,
  readOnly: true,
  async run(_input, speech) {
    const [approvals, teammates] = await Promise.all([listApprovals(), listTeammates()]);
    const facts = approvalsOf(approvals, teammates, speech);
    return { text: describeApprovals(facts, speech), structured: facts };
  },
});

const searchHistoryTool = defineTool({
  name: "search_history",
  title: "Search chats",
  description:
    "Searches the owner's chats with their teammates for words: what the owner asked and what teammates replied, newest first, each with who said it, the chat, when, and a short excerpt. Use it when the owner asks what was said or found about something, or to find a run whose id you don't have. Archived chats aren't searched.",
  input: z.object({
    query: z.string().trim().min(2).max(200).describe("Words to look for, like a name or a topic."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_RESULTS)
      .optional()
      .describe(`How many results, ${DEFAULT_RESULTS} unless asked.`),
  }),
  output: historySchema,
  readOnly: true,
  async run({ query, limit = DEFAULT_RESULTS }, speech) {
    const [results, teammates, chats] = await Promise.all([
      searchMessages(query, limit + 1),
      listTeammates(),
      readChats(),
    ]);
    const facts = historyOf(
      query,
      results,
      limit,
      { teammates, chats: [...chats.values()] },
      speech,
    );
    return { text: describeHistory(facts, speech), structured: facts };
  },
});

const listAutomationsTool = defineTool({
  name: "list_automations",
  title: "List automations",
  description:
    "The automations that start teammates' work on their own: schedules, page watches, webhooks, and Gmail and Calendar triggers, each with its teammate, what it does, when it runs and when it runs next. Use it when the owner asks what runs on its own, what is scheduled, or what a teammate does routinely.",
  input: z.object({ teammate: teammateInput.optional().describe("Only this teammate's.") }),
  output: automationsSchema,
  readOnly: true,
  async run({ teammate: asked }, speech) {
    const [schedules, triggers, teammates] = await Promise.all([
      listSchedules(),
      listTriggers(),
      listTeammates(),
    ]);
    const member = asked ? findTeammate(teammates, asked) : null;
    const facts = automationsOf(schedules, triggers, teammates, member?.id ?? null, speech);
    return {
      text: describeAutomations(facts, speech, member?.name ?? null),
      structured: facts,
    };
  },
});

export const READ_TOOLS = [
  listTeammatesTool,
  teammateStatusTool,
  getRunTool,
  listApprovalsTool,
  searchHistoryTool,
  listAutomationsTool,
] as const;
