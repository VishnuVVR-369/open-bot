import "server-only";
import type { ApprovalView } from "@open-bot/api";
import { APPROVAL_KINDS, type ApprovalKind } from "@open-bot/domain";
import { z } from "zod";
import { chatHref } from "@/lib/utils";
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

const MAX_APPROVALS = 10;

/** What each kind of approval asks to do, after "wants to". */
const KIND_WORDS: Record<ApprovalKind, string> = {
  command: "run a command",
  file_change: "change files",
  action: "do something",
  purchase: "make a purchase",
  email: "send an email",
  account_write: "change something in one of your accounts",
  account_outward: "do something other people will see, from one of your accounts",
};

export const approvalsSchema = z.object({
  approvals: z.array(
    z.object({
      id: z.string().describe("The approval to decide."),
      kind: z.enum(APPROVAL_KINDS),
      teammate: z.string(),
      teammateId: z.string(),
      what: z.string().describe("What the teammate wants to do."),
      why: z.string().describe("The details it gave, shortened."),
      askedAt: z.string(),
      runId: z.string(),
      url: z.string().describe("Where the owner can see and decide it in open-bot."),
    }),
  ),
  more: z.number(),
});
export type ApprovalsFacts = z.infer<typeof approvalsSchema>;

/** Pending approvals, oldest first: the one waiting longest is the one to answer first. */
export function approvalsOf(
  approvals: readonly ApprovalView[],
  teammates: readonly { id: string; name: string }[],
  speech: Pick<Speech, "appUrl">,
): ApprovalsFacts {
  const pending = approvals
    .filter((approval) => approval.status === "pending")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const { shown, more } = bounded(pending, MAX_APPROVALS);
  return {
    approvals: shown.map((approval) => ({
      id: approval.id,
      kind: approval.kind,
      teammate:
        teammates.find((teammate) => teammate.id === approval.teammateId)?.name ?? "A teammate",
      teammateId: approval.teammateId,
      what: oneLine(approval.title),
      why: clip(approval.detail, 300),
      askedAt: approval.createdAt,
      runId: approval.runId,
      url: link(speech, chatHref(approval.chatId, approval.runId)),
    })),
    more,
  };
}

/** The approvals waiting on the owner, as text to say. */
export function describeApprovals(facts: ApprovalsFacts, speech: Speech): string {
  const { approvals, more } = facts;
  if (!approvals.length) return "Nothing is waiting for the owner's approval.";
  const total = approvals.length + more;
  const lines = approvals.map((approval) =>
    [
      `${approval.teammate} wants to ${KIND_WORDS[approval.kind]}: ${sentence(approval.what)}`,
      approval.why ? sentence(approval.why) : "",
      `Asked ${when(approval.askedAt, speech)}. Approval id ${approval.id}.`,
    ]
      .filter(Boolean)
      .join(" "),
  );
  return [
    `${count(total, "approval")} ${total === 1 ? "is" : "are"} waiting for the owner${total > 1 ? ", oldest first" : ""}.`,
    ...lines,
    andMore(more, "approval"),
    `The owner can also decide them in open-bot: ${link(speech, "/approvals")}`,
  ]
    .filter(Boolean)
    .join("\n");
}
