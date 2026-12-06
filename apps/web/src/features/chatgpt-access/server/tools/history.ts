import "server-only";
import type { SearchResultView } from "@/lib/types";
import { chatHref } from "@/lib/utils";
import { z } from "zod";
import { chatName, type RunChat } from "./run";
import { count, link, oneLine, type Speech, when } from "./speech";

export const DEFAULT_RESULTS = 8;
export const MAX_RESULTS = 20;

export const historySchema = z.object({
  query: z.string(),
  results: z.array(
    z.object({
      from: z.string().describe("Who said it: the owner, or a teammate by name."),
      teammateId: z.string().nullable(),
      chat: z.object({ id: z.string(), name: z.string() }),
      at: z.string(),
      excerpt: z.string(),
      runId: z.string().nullable().describe("For a teammate's reply: pass it to get_run."),
      url: z.string(),
    }),
  ),
  moreMayMatch: z
    .boolean()
    .describe("More matched than were given: search again with more specific words."),
});
export type HistoryFacts = z.infer<typeof historySchema>;

/** Search results with names and links, cut to `limit`; one more than that means there are more. */
export function historyOf(
  query: string,
  results: readonly SearchResultView[],
  limit: number,
  names: {
    teammates: readonly { id: string; name: string }[];
    chats: readonly (RunChat & { id: string })[];
  },
  speech: Pick<Speech, "appUrl">,
): HistoryFacts {
  return {
    query,
    results: results.slice(0, limit).map((result) => ({
      from:
        result.from === "you"
          ? "the owner"
          : (names.teammates.find((teammate) => teammate.id === result.teammateId)?.name ??
            "a teammate"),
      teammateId: result.teammateId,
      chat: {
        id: result.chatId,
        name: chatName(names.chats.find((chat) => chat.id === result.chatId) ?? null),
      },
      at: result.createdAt,
      excerpt: oneLine(result.excerpt),
      runId: result.runId,
      url: link(speech, chatHref(result.chatId, result.runId)),
    })),
    moreMayMatch: results.length > limit,
  };
}

/** What the search found, newest first, as text to say. */
export function describeHistory(facts: HistoryFacts, speech: Speech): string {
  if (!facts.results.length) return `Nothing in the open chats mentions "${facts.query}".`;
  const lines = facts.results.map((result) => {
    const who = result.from === "the owner" ? "The owner" : result.from;
    const run = result.runId ? ` Run id ${result.runId}.` : "";
    return `${who}, ${when(result.at, speech)} in ${result.chat.name}: "${result.excerpt}"${run}`;
  });
  return [
    `${count(facts.results.length, "match", "matches")} for "${facts.query}"${facts.results.length > 1 ? ", newest first" : ""}.`,
    ...lines,
    facts.moreMayMatch
      ? "Older ones may match too; search with more specific words to find them."
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}
