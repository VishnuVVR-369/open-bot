import "server-only";
import { currentActivity, pendingRequest, replyText, triggerLabel } from "@open-bot/chat-core";
import {
  type ChatNaming,
  chatPlace,
  COMPUTER_PATHS,
  RUN_STATUSES,
  RUN_WAITS,
} from "@open-bot/domain";
import { z } from "zod";
import type { RunRecord } from "@/features/chat/server";
import { failureLine } from "@/lib/status";
import { chatHref } from "@/lib/utils";
import {
  andMore,
  bounded,
  clip,
  duration,
  link,
  oneLine,
  sentence,
  type Speech,
  when,
} from "./speech";

/** The chat a run is in, as far as naming it goes. */
export interface RunChat extends ChatNaming {
  main: boolean;
}

/** Who and where, for words about a run. */
export interface RunPlace {
  teammates: readonly { id: string; name: string }[];
  chat: RunChat | null;
}

const MAX_OUTPUTS = 5;

export const runSchema = z.object({
  id: z.string().describe("Pass it to get_run for the whole reply and what the run made."),
  teammate: z.string(),
  teammateId: z.string(),
  chat: z.object({ id: z.string(), name: z.string() }),
  asked: z.string().describe("What the teammate was asked to do, shortened."),
  status: z.enum(RUN_STATUSES),
  waitingFor: z.enum(RUN_WAITS).nullable(),
  waitingOn: z
    .string()
    .nullable()
    .describe("What it waits on the owner for: the approval's title or the takeover's reason."),
  activity: z.string().nullable().describe("What it is doing right now, while it works."),
  plan: z
    .object({ done: z.number(), total: z.number(), current: z.string().nullable() })
    .nullable(),
  note: z.string().nullable().describe("Its latest progress note, shortened."),
  reply: z.string().nullable().describe("Its final reply, shortened."),
  error: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  pages: z.array(z.object({ id: z.string(), title: z.string(), url: z.string() })),
  morePages: z.number(),
  files: z.array(z.object({ path: z.string(), url: z.string() })),
  moreFiles: z.number(),
  url: z.string().describe("The run in its chat in open-bot, for the owner to open signed in."),
});
export type RunFacts = z.infer<typeof runSchema>;

/** "their main chat", "Book the Lisbon flights", "a scheduled task". */
export function chatName(chat: RunChat | null): string {
  if (chat?.main) return "their main chat";
  return chatPlace(chat);
}

/** What the teammate was asked: your message, what an automation gave it, or what started it. */
export function runAsk(record: RunRecord, place: RunPlace, max: number): string {
  if (record.message) return clip(record.message, max);
  const label = triggerLabel(record.view, place.teammates);
  if (record.view.automationPrompt)
    return clip(`${label ? `${label.text}: ` : ""}${record.view.automationPrompt}`, max);
  const prompt = clip(record.prompt, max);
  return label ? `${label.text}: ${prompt}` : prompt;
}

/** A file it changed that the owner can open: inside the computer's home, not Codex's own. */
function openable(path: string) {
  return (
    path.startsWith("/home/agent/") &&
    path !== COMPUTER_PATHS.codexHome &&
    !path.startsWith(`${COMPUTER_PATHS.codexHome}/`)
  );
}

/** The facts about a run, with replies and notes cut to `replyChars`. */
export function runFacts(
  record: RunRecord,
  place: RunPlace,
  speech: Pick<Speech, "appUrl">,
  { replyChars, askChars = 200 }: { replyChars: number; askChars?: number },
): RunFacts {
  const { view } = record;
  const items = view.timeline.items;
  const status = view.timeline.status;
  const waiting = status === "waiting" ? pendingRequest(items) : undefined;
  const plan = items.findLast((item) => item.kind === "plan");
  const note = items.findLast((item) => item.kind === "message" && item.phase === "commentary");
  const reply = replyText(items);
  const pages = new Map<string, { id: string; title: string; url: string }>();
  const files = new Set<string>();
  for (const item of items) {
    if (item.kind === "page")
      pages.set(item.pageId, {
        id: item.pageId,
        title: item.title,
        url: link(speech, `/pages/${item.pageId}`),
      });
    if (item.kind === "file_change")
      for (const change of item.changes) {
        if (change.change === "delete") files.delete(change.path);
        else if (openable(change.path)) files.add(change.path);
      }
  }
  const shownPages = bounded([...pages.values()], MAX_OUTPUTS);
  const shownFiles = bounded([...files], MAX_OUTPUTS);
  return {
    id: view.id,
    teammate: place.teammates.find((member) => member.id === view.teammateId)?.name ?? "A teammate",
    teammateId: view.teammateId,
    chat: { id: record.chatId, name: chatName(place.chat) },
    asked: runAsk(record, place, askChars),
    status,
    waitingFor: status === "waiting" ? (view.timeline.waitingFor ?? "approval") : null,
    waitingOn:
      waiting?.kind === "approval"
        ? oneLine(waiting.title)
        : waiting?.kind === "takeover_request"
          ? oneLine(waiting.reason)
          : null,
    activity: status === "running" ? currentActivity(items) : null,
    plan:
      plan?.kind === "plan" && plan.steps.length
        ? {
            done: plan.steps.filter((step) => step.status === "completed").length,
            total: plan.steps.length,
            current: plan.steps.find((step) => step.status === "inProgress")?.step ?? null,
          }
        : null,
    note: note?.kind === "message" && note.text.trim() ? clip(note.text, 300) : null,
    reply: reply ? clip(reply, replyChars) : null,
    error: status === "failed" ? failureLine(record.error ?? view.timeline.error ?? null) : null,
    createdAt: view.createdAt,
    startedAt: view.startedAt,
    completedAt: view.completedAt,
    pages: shownPages.shown,
    morePages: shownPages.more,
    files: shownFiles.shown.map((path) => ({
      path,
      url: link(speech, `/api/files/download?path=${encodeURIComponent(path)}&inline=1`),
    })),
    moreFiles: shownFiles.more,
    url: link(speech, chatHref(record.chatId, view.id)),
  };
}

/** Where a run stands, in a sentence or two: "It finished today at 9:02 AM after 4 minutes." */
export function runStanding(run: RunFacts, speech: Pick<Speech, "now" | "timeZone">): string {
  switch (run.status) {
    case "queued":
      return `It is up next, asked ${when(run.createdAt, speech)}.`;
    case "starting":
      return "It is getting ready.";
    case "running": {
      const started = run.startedAt ? `It started ${when(run.startedAt, speech)}` : "It started";
      const plan = run.plan
        ? ` It is on step ${Math.min(run.plan.done + 1, run.plan.total)} of ${run.plan.total}${run.plan.current ? `: ${sentence(run.plan.current)}` : "."}`
        : "";
      const now = run.activity ? ` Right now: ${sentence(run.activity)}` : "";
      return `${started} and is still working.${plan}${now}`;
    }
    case "waiting":
      return run.waitingFor === "takeover"
        ? `It is waiting for the owner to take over its screen${run.waitingOn ? `: ${sentence(run.waitingOn)}` : "."}`
        : `It is waiting for the owner's approval${run.waitingOn ? `: ${sentence(run.waitingOn)}` : "."} Use list_approvals to see it.`;
    case "completed": {
      const took =
        run.startedAt && run.completedAt
          ? ` after ${duration(new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime())}`
          : "";
      return `It finished ${when(run.completedAt ?? run.createdAt, speech)}${took}.`;
    }
    case "failed":
      return `It failed ${when(run.completedAt ?? run.createdAt, speech)}. ${run.error ?? ""}`.trim();
    case "interrupted":
      return `It was stopped ${when(run.completedAt ?? run.createdAt, speech)}.`;
  }
}

/** What a run made: its pages and files, with links, in a sentence each. */
export function runOutputs(run: RunFacts): string[] {
  const lines: string[] = [];
  if (run.pages.length)
    lines.push(
      `Pages it published: ${run.pages.map((page) => `${oneLine(page.title)}, ${page.url}`).join("; ")}. ${andMore(run.morePages, "page")}`.trim(),
    );
  if (run.files.length)
    lines.push(
      `Files it saved: ${run.files.map((file) => `${file.path.split("/").pop()}, ${file.url}`).join("; ")}. ${andMore(run.moreFiles, "file")}`.trim(),
    );
  return lines;
}

/** One run in full, for `get_run`. */
export function describeRun(run: RunFacts, speech: Speech): string {
  const lines = [
    `${run.teammate}'s run in ${run.chat.name}, asked ${when(run.createdAt, speech)}: ${sentence(run.asked)}`,
    runStanding(run, speech),
    run.note && run.status !== "completed" ? `Latest note: ${sentence(run.note)}` : "",
    run.reply ? `Reply: ${run.reply}` : "",
    ...runOutputs(run),
    `Open it in open-bot: ${run.url}`,
  ];
  return lines.filter(Boolean).join("\n");
}
