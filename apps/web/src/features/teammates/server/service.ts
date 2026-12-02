import "server-only";
import type {
  ApiInputs,
  ApiOutputs,
  PendingProposalView,
  TeammateProfileView,
} from "@open-bot/api";
import {
  approvalRules,
  teammates,
  chats,
  instructionProposals,
  lessons,
  purchases,
  runs,
  teammateRevision,
  vaultItems,
} from "@open-bot/db";
import {
  monthStart,
  nextTeammateColor,
  SPENDING_PURCHASE_STATUSES,
  teammateBundleSchema,
} from "@open-bot/domain";
import { and, asc, desc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import { ApiError } from "@/lib/server/api/errors";
import { db } from "@/lib/server/db";
import { worker, WorkerError } from "@/lib/server/worker";
import type { LessonView, ProposalView, PurchaseView, SpendingView } from "@/lib/types";

/**
 * The owner's changes to teammates. The worker's teammate service makes them (it owns the
 * teammate tables, see packages/db/src/owners.ts); this checks what the owner sent and passes it on.
 * The reads after them are for a teammate's page and its tabs.
 */

type Inputs = ApiInputs["teammates"];
type Outputs = ApiOutputs["teammates"];

/** Write the teammate's workspace now; before its next run is soon enough if the computer's away. */
export async function syncWorkspace(teammateId: string) {
  await worker.teammates.sync({ teammateId }).catch(() => {});
}

export async function createTeammate({
  profile,
  templateId,
  starterIds,
  areaId,
}: Inputs["create"]): Promise<Outputs["create"]> {
  return worker.teammates.create({
    ...profile,
    template_id: templateId ?? undefined,
    starter_ids: starterIds,
    // Only when there is one: a worker from before areas refuses fields it doesn't know.
    ...(areaId ? { area_id: areaId } : {}),
  });
}

export async function updateTeammate({
  teammateId,
  profile,
  revision,
}: Inputs["update"]): Promise<Outputs["update"]> {
  return worker.teammates.update({ teammateId, changes: profile, expected_revision: revision });
}

export async function duplicateTeammate({
  teammateId,
  name,
  copyMemory,
  copyId,
}: Inputs["duplicate"]): Promise<Outputs["duplicate"]> {
  try {
    return await worker.teammates.duplicate({ teammateId, name, copyMemory, copyId });
  } catch (error) {
    // Its only refusal of that kind: the id is another teammate's, not a change since.
    if (error instanceof WorkerError && error.status === 409)
      throw new ApiError("CONFLICT", error.message);
    throw error;
  }
}

/** The first thing wrong with an exported file, in words. */
function bundleProblem(file: string): string | null {
  let json: unknown;
  try {
    json = JSON.parse(file);
  } catch {
    return "This isn't an open-bot teammate file.";
  }
  const parsed = teammateBundleSchema.safeParse(json);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  return issue?.path.length
    ? `The file has a problem at ${issue.path.join(".")}: ${issue.message}`
    : (issue?.message ?? "The file couldn't be read.");
}

export async function importTeammate({ file }: Inputs["import"]): Promise<Outputs["import"]> {
  const problem = bundleProblem(file);
  if (problem) throw new ApiError("BAD_REQUEST", problem);
  return worker.teammates.import({ bundle: teammateBundleSchema.parse(JSON.parse(file)) });
}

export async function setLead({ teammateId }: Inputs["setLead"]): Promise<{ ok: true }> {
  return worker.teammates.setLead({ teammateId });
}

/**
 * Archive a teammate: its chats are archived, its automations paused and its work stopped, all at
 * once. Its screen stops and its browser history goes; sign-ins stay shared with the other screens.
 */
export async function archiveTeammate({ teammateId }: Inputs["archive"]): Promise<{ ok: true }> {
  return worker.teammates.archive({ teammateId });
}

/** A teammate's monthly budget, or none so it can't pay at all, and what it may buy on its own. */
export async function setBudget(input: Inputs["setBudget"]): Promise<{ ok: true }> {
  return worker.teammates.setBudget(input);
}

/** Take a teammate's suggested instructions; they apply from its next message. */
export async function acceptProposal({
  proposalId,
  expectedInstructions,
}: ApiInputs["proposals"]["accept"]): Promise<{ ok: true }> {
  return worker.proposals.accept({ proposalId, expectedInstructions });
}

export async function dismissProposal({
  proposalId,
}: ApiInputs["proposals"]["dismiss"]): Promise<{ ok: true }> {
  return worker.proposals.dismiss({ proposalId });
}

/** The color a new teammate starts with: the one the team uses least, as the worker picks. */
export async function nextColor(): Promise<string> {
  const rows = await db
    .select({ color: teammates.color })
    .from(teammates)
    .where(isNull(teammates.archivedAt));
  return nextTeammateColor(rows.map((row) => row.color));
}

/** A teammate's page: its profile, its chats, a suggestion waiting for you, and its rules. */
export type TeammatePage = NonNullable<Awaited<ReturnType<typeof getTeammatePage>>>;

export async function getTeammatePage(teammateId: string) {
  const [teammate] = await db
    .select()
    .from(teammates)
    .where(and(eq(teammates.id, teammateId), isNull(teammates.archivedAt)));
  if (!teammate) return null;
  const [teammateChats, proposal, rules] = await Promise.all([
    db
      .select({
        id: chats.id,
        kind: chats.kind,
        title: chats.title,
        main: chats.main,
        lastActivityAt: chats.lastActivityAt,
      })
      .from(chats)
      .where(
        and(eq(chats.teammateId, teammateId), isNull(chats.archivedAt), ne(chats.kind, "helper")),
      )
      .orderBy(desc(chats.lastActivityAt)),
    pendingProposal(teammateId),
    db
      .select({ id: approvalRules.id, kind: approvalRules.kind, pattern: approvalRules.pattern })
      .from(approvalRules)
      .where(eq(approvalRules.teammateId, teammateId))
      .orderBy(asc(approvalRules.createdAt)),
  ]);
  return {
    teammate,
    // What the form sends back with a save, so a save over a newer change is refused.
    revision: teammateRevision(teammate),
    chats: teammateChats.map((chat) => ({
      ...chat,
      lastActivityAt: chat.lastActivityAt.toISOString(),
    })),
    proposal,
    rules,
  };
}

/** A teammate's profile to edit on the phone, with the revision a save sends back. */
export async function getTeammateProfile(teammateId: string): Promise<TeammateProfileView> {
  const [teammate] = await db
    .select()
    .from(teammates)
    .where(and(eq(teammates.id, teammateId), isNull(teammates.archivedAt)));
  if (!teammate) throw new ApiError("NOT_FOUND", "That teammate no longer exists or is archived.");
  const { name, role, instructions, color, emoji, autonomy } = teammate;
  return {
    teammateId,
    profile: { name, role, instructions, color, emoji, autonomy },
    revision: teammateRevision(teammate),
  };
}

/** A teammate's name, for the page title, or null if there's none by that id. */
export async function teammateName(teammateId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(teammateId)) return null;
  const [row] = await db
    .select({ name: teammates.name })
    .from(teammates)
    .where(eq(teammates.id, teammateId));
  return row?.name ?? null;
}

/**
 * The suggestion waiting from a teammate, with its instructions now, for the phone: the web's page
 * reads the same suggestion beside the teammate. Null when none waits, or the teammate is archived.
 */
export async function pendingProposalFor(teammateId: string): Promise<PendingProposalView | null> {
  const [teammate] = await db
    .select({ instructions: teammates.instructions })
    .from(teammates)
    .where(and(eq(teammates.id, teammateId), isNull(teammates.archivedAt)));
  if (!teammate) throw new ApiError("NOT_FOUND", "No such teammate.");
  const proposal = await pendingProposal(teammateId);
  return proposal ? { ...proposal, teammateId, instructionsNow: teammate.instructions } : null;
}

async function pendingProposal(teammateId: string): Promise<ProposalView | null> {
  const [row] = await db
    .select()
    .from(instructionProposals)
    .where(
      and(
        eq(instructionProposals.teammateId, teammateId),
        eq(instructionProposals.status, "pending"),
      ),
    )
    .orderBy(desc(instructionProposals.createdAt))
    .limit(1);
  return row
    ? {
        id: row.id,
        current: row.current,
        proposed: row.proposed,
        reason: row.reason,
        createdAt: row.createdAt.toISOString(),
      }
    : null;
}

export async function listLessons(teammateId: string): Promise<LessonView[]> {
  const rows = await db
    .select({ lesson: lessons, chatId: runs.chatId })
    .from(lessons)
    .leftJoin(runs, eq(runs.id, lessons.runId))
    .where(eq(lessons.teammateId, teammateId))
    .orderBy(desc(lessons.createdAt));
  return rows.map(({ lesson, chatId }) => ({
    id: lesson.id,
    text: lesson.text,
    createdAt: lesson.createdAt.toISOString(),
    runId: lesson.runId,
    chatId,
  }));
}

export async function getSpending(teammateId: string): Promise<SpendingView | null> {
  const [teammate] = await db
    .select({ budget: teammates.monthlyBudgetCents, autoApprove: teammates.autoApproveCents })
    .from(teammates)
    .where(eq(teammates.id, teammateId));
  if (!teammate) return null;
  const [rows, [spent]] = await Promise.all([
    db
      .select({
        purchase: purchases,
        cardName: vaultItems.name,
        cardHint: vaultItems.hint,
      })
      .from(purchases)
      .leftJoin(vaultItems, eq(vaultItems.id, purchases.cardId))
      .where(eq(purchases.teammateId, teammateId))
      .orderBy(desc(purchases.createdAt))
      .limit(50),
    db
      .select({ total: sql<number>`coalesce(sum(${purchases.amountCents}), 0)::int` })
      .from(purchases)
      .where(
        and(
          eq(purchases.teammateId, teammateId),
          inArray(purchases.status, [...SPENDING_PURCHASE_STATUSES]),
          gte(purchases.createdAt, monthStart()),
        ),
      ),
  ]);
  return {
    budgetCents: teammate.budget,
    autoApproveCents: teammate.autoApprove,
    spentCents: spent?.total ?? 0,
    purchases: rows.map(({ purchase, cardName, cardHint }): PurchaseView => ({
      id: purchase.id,
      teammateId: purchase.teammateId,
      card: cardName ? `${cardName} (${cardHint})` : null,
      amountCents: purchase.amountCents,
      merchant: purchase.merchant,
      description: purchase.description,
      status: purchase.status,
      note: purchase.note,
      chatId: purchase.chatId,
      runId: purchase.runId,
      createdAt: purchase.createdAt.toISOString(),
    })),
  };
}
