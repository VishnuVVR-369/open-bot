import { approvalRules, approvals, configurationRevision, type Queryable } from "@open-bot/db";
import {
  type AccountActionPreview,
  type AccountApprovalKind,
  type ApprovalDecision,
  type ApprovalItem,
  type ApprovalKind,
  approvalQuotes,
  DEFERRED_APPROVAL_KINDS,
  formatMoney,
  invalidRulePattern,
  isAccountApproval,
  type NativeApprovalKind,
  ruleAllowed,
  type RuleKind,
  rulesCover,
  type ViaApp,
} from "@open-bot/domain";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { publishApp, type Context } from "../../context";
import { createNotification } from "../notifications";
import { enqueueRun } from "../../runs/queue";
import { appendRunEvent } from "../../runs/events";
import type { RunSession } from "../../runs/session";
import type { SessionRegistry } from "../../runs/registry";
import { WorkerError } from "../../core/errors";

const ACTION_WAIT_MS = 10 * 60_000;

type Rule = typeof approvalRules.$inferSelect;

interface ApprovalInput {
  kind: ApprovalKind;
  title: string;
  detail: string;
  itemId: string;
  subject?: string;
  /** No "always allow": this kind of change is asked about every time. */
  askEveryTime?: boolean;
  /** What an action on your accounts will do, for the approval card. */
  preview?: AccountActionPreview;
  payload?: Record<string, unknown>;
}

/**
 * Approval requests: Codex's own (commands and file changes, which wait as long as the turn lives)
 * and the teammates' request_approval tool (which waits up to 10 minutes, then continues in a new run).
 */
/** An owner's decision that can't be recorded; the message says why. */
export class ApprovalError extends WorkerError {}

/**
 * Close these approvals, if they still wait: what they asked about was cancelled or expired
 * elsewhere (an account action on a connection that changed, say).
 */
export async function expireApprovals(db: Queryable, approvalIds: string[]): Promise<void> {
  if (!approvalIds.length) return;
  await db
    .update(approvals)
    .set({ status: "expired", decidedAt: new Date() })
    .where(and(inArray(approvals.id, approvalIds), eq(approvals.status, "pending")));
}

/**
 * What a decision moves along elsewhere: the purchase or account action it was asked about. Their
 * owners write those tables; the approvals feature takes these by name instead of importing them,
 * so the two don't import each other (`APPROVAL_OUTCOMES` in apps/worker/src/approval-outcomes.ts).
 */
export interface ApprovalOutcomes {
  /** Links a purchase to the approval that asks about it. */
  askAboutPurchase(db: Queryable, purchaseId: string, approvalId: string): Promise<void>;
  /** Records the decision on a purchase; the purchase, if this approval was about one. */
  decidePurchase(
    db: Queryable,
    approvalId: string,
    decision: ApprovalDecision,
  ): Promise<{ id: string; amountCents: number } | undefined>;
  /** Moves an action on your accounts on with its approval, in the same transaction. */
  decideAccountAction(db: Queryable, approvalId: string, decision: ApprovalDecision): Promise<void>;
}

export class ApprovalService {
  /** Runs waiting for a decision, by approval id. */
  private readonly waiters = new Map<
    string,
    { runId: string; resolve: (decision: ApprovalDecision | "pending") => void }
  >();

  constructor(
    private readonly ctx: Context,
    private readonly sessions: SessionRegistry,
    private readonly outcomes: ApprovalOutcomes,
  ) {}

  private async create(session: RunSession, input: ApprovalInput): Promise<string> {
    const approvalId = await this.insert(this.ctx.db, session, input);
    await this.announce(session, approvalId, input);
    return approvalId;
  }

  /** Save an approval, in the caller's transaction when given one. Nobody hears of it yet. */
  private async insert(db: Queryable, session: RunSession, input: ApprovalInput): Promise<string> {
    const [row] = await db
      .insert(approvals)
      .values({
        runId: session.run.id,
        teammateId: session.teammate.id,
        chatId: session.chat.id,
        kind: input.kind,
        title: input.title,
        detail: input.detail,
        payload: {
          ...input.payload,
          ...(input.subject ? { subject: input.subject } : {}),
          ...(input.askEveryTime ? { askEveryTime: true } : {}),
        },
        itemId: input.itemId,
      })
      .returning({ id: approvals.id });
    return row!.id;
  }

  /** Show a saved approval in the run, and tell you about it. */
  private async announce(
    session: RunSession,
    approvalId: string,
    input: ApprovalInput,
  ): Promise<void> {
    session.putItem({
      id: input.itemId,
      kind: "approval",
      approvalId,
      approvalKind: input.kind,
      ...(input.subject ? { subject: input.subject } : {}),
      ...(input.askEveryTime ? { askEveryTime: true } : {}),
      ...(input.preview ? { preview: input.preview } : {}),
      title: input.title,
      detail: input.detail,
      decision: "pending",
      status: "running",
      startedAt: session.now(),
    });
    await createNotification(this.ctx, {
      kind: "approval",
      title: `${session.teammate.name} needs your approval`,
      body: input.title,
      teammateId: session.teammate.id,
      chatId: session.chat.id,
      runId: session.run.id,
      approvalId,
      approvalKind: input.kind,
    });
    await publishApp(this.ctx, { type: "approvals" });
  }

  /**
   * Ask about an action on one of your accounts. The action row and its approval are saved in one
   * transaction, already linked, before anyone hears of the approval; `save` inserts the action
   * with the approval's id. Deciding updates the action in the same transaction as the approval.
   */
  async requestAccountAction(
    session: RunSession,
    input: {
      kind: AccountApprovalKind;
      title: string;
      detail: string;
      itemId: string;
      /** The tool, for "Always allow" on account_write. */
      subject: string;
      preview: AccountActionPreview | null;
      actionId: string;
    },
    save: (tx: Queryable, approvalId: string) => Promise<void>,
  ): Promise<string> {
    const approval: ApprovalInput = {
      kind: input.kind,
      title: input.title,
      detail: input.detail,
      itemId: input.itemId,
      ...(input.kind === "account_write" ? { subject: input.subject } : {}),
      ...(input.preview ? { preview: input.preview } : {}),
      payload: { actionId: input.actionId, ...(input.preview ? { preview: input.preview } : {}) },
    };
    const approvalId = await this.ctx.db.transaction(async (tx) => {
      const id = await this.insert(tx, session, approval);
      await save(tx, id);
      return id;
    });
    await this.announce(session, approvalId, approval);
    return approvalId;
  }

  private wait(
    runId: string,
    approvalId: string,
    timeoutMs?: number,
  ): Promise<ApprovalDecision | "pending"> {
    return new Promise((resolve) => {
      const timer = timeoutMs
        ? setTimeout(() => {
            this.waiters.delete(approvalId);
            resolve("pending");
          }, timeoutMs)
        : null;
      this.waiters.set(approvalId, {
        runId,
        resolve: (decision) => {
          if (timer) clearTimeout(timer);
          this.waiters.delete(approvalId);
          resolve(decision);
        },
      });
    });
  }

  /** The run ended: its waits are over, so later decisions start a new run instead. */
  releaseRun(runId: string): void {
    for (const waiter of [...this.waiters.values()])
      if (waiter.runId === runId) waiter.resolve("pending");
  }

  /** The teammate's "always allow" rules. */
  rulesFor(teammateId: string): Promise<Rule[]> {
    return this.ctx.db.select().from(approvalRules).where(eq(approvalRules.teammateId, teammateId));
  }

  private async allowedByRule(teammateId: string, kind: RuleKind, text: string) {
    return rulesCover(await this.rulesFor(teammateId), kind, text);
  }

  async requestNative(
    session: RunSession,
    input: {
      kind: NativeApprovalKind;
      title: string;
      detail: string;
      itemId: string;
      subject?: string;
    },
  ): Promise<boolean> {
    if (await this.allowedByRule(session.teammate.id, input.kind, input.subject ?? input.title))
      return true;
    if (
      input.kind === "command" &&
      input.subject &&
      (await this.approvedInRun(session, input.subject))
    )
      return true;
    const approvalId = await this.create(session, input);
    const decision = await session.whileWaiting("approval", () =>
      this.wait(session.run.id, approvalId),
    );
    return decision === "approved";
  }

  /**
   * Whether you already approved this exact command, quoted in a request_approval from this run
   * (or the run it started, for a decision that came late). Codex asking again about the command
   * you just approved would ask you the same thing twice.
   */
  private async approvedInRun(session: RunSession, command: string): Promise<boolean> {
    const { run } = session;
    const runIds = [run.id];
    if (run.trigger === "approval" && run.parentRunId) runIds.push(run.parentRunId);
    const approved = await this.ctx.db
      .select({ title: approvals.title, detail: approvals.detail })
      .from(approvals)
      .where(
        and(
          inArray(approvals.runId, runIds),
          eq(approvals.teammateId, session.teammate.id),
          eq(approvals.kind, "action"),
          eq(approvals.status, "approved"),
        ),
      );
    return approved.some((row) => approvalQuotes(`${row.title}\n${row.detail}`, command));
  }

  /**
   * Ask before an action the teammate describes. An "always allow" rule for `subject` (or the title)
   * skips the question, except with `askEveryTime`, which permission grants use.
   *
   * With `operation`, the approval belongs to that exact tool call. When it is decided after the
   * teammate stopped waiting, the follow-up run may repeat the call once without asking again.
   */
  async requestAction(
    session: RunSession,
    input: {
      title: string;
      detail: string;
      itemId: string;
      subject?: string;
      askEveryTime?: boolean;
      operation?: { tool: string; arguments: Record<string, unknown> };
    },
  ): Promise<ApprovalDecision | "pending"> {
    const { askEveryTime, operation, ...details } = input;
    const operationKey = operation ? configurationRevision(operation) : null;
    if (operationKey && (await this.consumeLateApproval(session, operationKey))) return "approved";
    if (
      !askEveryTime &&
      (await this.allowedByRule(session.teammate.id, "action", input.subject ?? input.title))
    )
      return "approved";
    const approvalId = await this.create(session, {
      kind: "action",
      ...details,
      ...(askEveryTime ? { askEveryTime } : {}),
      ...(operation ? { payload: { operation, operationKey } } : {}),
    });
    const decision = await session.whileWaiting("approval", () =>
      this.wait(session.run.id, approvalId, ACTION_WAIT_MS),
    );
    // Used up here, so the follow-up run can't repeat it.
    if (decision === "approved" && operation)
      await this.ctx.db
        .update(approvals)
        .set({ payload: sql`${approvals.payload} || '{"consumed":true}'::jsonb` })
        .where(eq(approvals.id, approvalId));
    return decision;
  }

  /** An approval given after its run stopped waiting, used once by the run it started. */
  private async consumeLateApproval(session: RunSession, operationKey: string): Promise<boolean> {
    if (session.run.trigger !== "approval" || !session.run.parentRunId) return false;
    const [receipt] = await this.ctx.db
      .update(approvals)
      .set({ payload: sql`${approvals.payload} || '{"consumed":true}'::jsonb` })
      .where(
        and(
          eq(approvals.runId, session.run.parentRunId),
          eq(approvals.teammateId, session.teammate.id),
          eq(approvals.chatId, session.chat.id),
          eq(approvals.status, "approved"),
          sql`${approvals.payload}->>'operationKey' = ${operationKey}`,
          sql`coalesce(${approvals.payload}->>'consumed', 'false') = 'false'`,
        ),
      )
      .returning({ id: approvals.id });
    return Boolean(receipt);
  }

  /**
   * Ask without waiting: what was asked about happens when you decide, even long after the run
   * ended. Returns the approval's id; `approvalDecided` tells its owner the decision.
   */
  async requestDeferred(
    session: RunSession,
    input: {
      kind: "email";
      title: string;
      detail: string;
      itemId: string;
      payload: Record<string, unknown>;
    },
    /** Saves what it's about, in the same transaction, linked to the approval's id. */
    save: (tx: Queryable, approvalId: string) => Promise<void>,
  ): Promise<string> {
    const approvalId = await this.ctx.db.transaction(async (tx) => {
      const id = await this.insert(tx, session, input);
      await save(tx, id);
      return id;
    });
    await this.announce(session, approvalId, input);
    return approvalId;
  }

  /** A purchase over the teammate's auto-approve amount. No rule covers it, so it always asks. */
  async requestPurchase(
    session: RunSession,
    input: { purchaseId: string; title: string; detail: string; itemId: string },
  ): Promise<ApprovalDecision | "pending"> {
    const approvalId = await this.create(session, {
      kind: "purchase",
      title: input.title,
      detail: input.detail,
      itemId: input.itemId,
    });
    await this.outcomes.askAboutPurchase(this.ctx.db, input.purchaseId, approvalId);
    return session.whileWaiting("approval", () =>
      this.wait(session.run.id, approvalId, ACTION_WAIT_MS),
    );
  }

  /**
   * Record your decision and deliver it to the teammate. Returns false if it was already decided.
   * With `alwaysAllow`, approving also saves a rule, so the teammate won't ask about this again.
   * `via` is the app you decided it from, like ChatGPT, kept with the decision.
   */
  async decide(
    approvalId: string,
    decision: ApprovalDecision,
    { alwaysAllow, via = null }: { alwaysAllow?: { pattern: string }; via?: ViaApp | null } = {},
  ): Promise<boolean> {
    const row = await this.ctx.db.transaction(async (tx) => {
      const [decided] = await tx
        .update(approvals)
        .set({ status: decision, decidedAt: new Date(), decidedVia: via })
        .where(and(eq(approvals.id, approvalId), eq(approvals.status, "pending")))
        .returning();
      // An action on your accounts moves on with its approval, or not at all.
      if (decided && isAccountApproval(decided.kind))
        await this.outcomes.decideAccountAction(tx, decided.id, decision);
      return decided;
    });
    if (!row) return false;
    if (
      decision === "approved" &&
      alwaysAllow &&
      ruleAllowed(row.kind) &&
      row.payload.askEveryTime !== true
    ) {
      // A rule for an account action covers its tool, whatever pattern came with the decision.
      const pattern =
        row.kind === "account_write" && typeof row.payload.subject === "string"
          ? row.payload.subject
          : alwaysAllow.pattern;
      await this.addRule(row.teammateId, row.kind, pattern);
    }
    // An approved purchase opens its card to the teammate for a while.
    const purchase =
      row.kind === "purchase"
        ? await this.outcomes.decidePurchase(this.ctx.db, row.id, decision)
        : undefined;
    if (purchase) await publishApp(this.ctx, { type: "purchases" });

    const item: ApprovalItem = {
      id: row.itemId,
      kind: "approval",
      approvalId: row.id,
      approvalKind: row.kind,
      ...(typeof row.payload.subject === "string" ? { subject: row.payload.subject } : {}),
      ...(row.payload.preview ? { preview: row.payload.preview as AccountActionPreview } : {}),
      title: row.title,
      detail: row.detail,
      decision,
      ...(via ? { decidedVia: via } : {}),
      status: "completed",
      startedAt: row.createdAt.toISOString(),
      completedAt: new Date().toISOString(),
    };
    const session = this.sessions.get(row.runId);
    if (session) session.putItem(item);
    else await appendRunEvent(this.ctx, row.runId, row.chatId, { type: "item", item });

    this.ctx.events.emit("approvalDecided", row.id);
    const waiter = this.waiters.get(approvalId);
    if (waiter) {
      waiter.resolve(decision);
    } else if (row.kind === "action" || row.kind === "purchase") {
      // The teammate stopped waiting, so tell it in a new run.
      const approved = purchase
        ? `[Approval] The user approved the purchase: "${row.title}" (purchase ${purchase.id}, ${formatMoney(purchase.amountCents)}). Its card can be filled with vault_fill for the next 30 minutes. Go ahead, call finish_purchase when checkout is done, then report back.`
        : row.payload.operation
          ? `[Approval] The user approved: "${row.title}". Make this exact tool call again now; the approval covers it once: ${JSON.stringify(row.payload.operation)}. If it says the teammate or connection changed since, read it again and tell the user instead of retrying with new values.`
          : `[Approval] The user approved: "${row.title}". Go ahead and do it now, then report back.`;
      await enqueueRun(this.ctx, {
        chatId: row.chatId,
        teammateId: row.teammateId,
        trigger: "approval",
        prompt:
          decision === "approved"
            ? approved
            : `[Approval] The user denied: "${row.title}". Don't do it. Briefly acknowledge, and continue with anything else that is left.`,
        parentRunId: row.runId,
      });
    }
    await publishApp(this.ctx, { type: "approvals" });
    return true;
  }

  /**
   * The owner's decision, from the app or from another app they use, like ChatGPT. Says how the approval ended: as decided here, or as it was
   * decided elsewhere first, or expired.
   */
  async decideAsOwner(
    approvalId: string,
    decision: ApprovalDecision,
    { alwaysAllow, via }: { alwaysAllow: { pattern: string } | null; via: ViaApp | null },
  ): Promise<{ decided: boolean; status: (typeof approvals.$inferSelect)["status"] }> {
    // Another app answers one approval at a time: it never lets a teammate stop asking.
    if (alwaysAllow && via) throw new ApprovalError(400, "Always allow is only set in open-bot.");
    if (alwaysAllow && decision === "approved") {
      const problem = await this.invalidRule(approvalId, alwaysAllow.pattern);
      if (problem) throw new ApprovalError(400, problem);
    }
    const decided = await this.decide(approvalId, decision, {
      alwaysAllow: alwaysAllow ?? undefined,
      via,
    });
    const [row] = await this.ctx.db
      .select({ status: approvals.status })
      .from(approvals)
      .where(eq(approvals.id, approvalId));
    if (!row) throw new ApprovalError(404, "That approval is gone.");
    return { decided, status: row.status };
  }

  /** Why an "always allow" pattern can't be saved for an approval, or null when it can. */
  async invalidRule(approvalId: string, pattern: string): Promise<string | null> {
    const [row] = await this.ctx.db
      .select({ kind: approvals.kind })
      .from(approvals)
      .where(eq(approvals.id, approvalId));
    return row ? invalidRulePattern(row.kind, pattern) : null;
  }

  async addRule(teammateId: string, kind: RuleKind, pattern: string): Promise<void> {
    await addApprovalRules(this.ctx.db, teammateId, [{ kind, pattern }]);
    await publishApp(this.ctx, { type: "teammates" });
  }

  async removeRule(ruleId: string): Promise<void> {
    await this.ctx.db.delete(approvalRules).where(eq(approvalRules.id, ruleId));
    await publishApp(this.ctx, { type: "teammates" });
  }

  /**
   * Native approvals can't outlive their turn. Action and purchase approvals stay answerable after
   * the run ends.
   */
  async expireForRun(runId: string): Promise<void> {
    const expired = await this.ctx.db
      .update(approvals)
      .set({ status: "expired", decidedAt: new Date() })
      .where(
        and(
          eq(approvals.runId, runId),
          eq(approvals.status, "pending"),
          notInArray(approvals.kind, [...DEFERRED_APPROVAL_KINDS]),
        ),
      )
      .returning();
    for (const row of expired) {
      this.waiters.delete(row.id);
      this.ctx.events.emit("approvalDecided", row.id);
      await appendRunEvent(this.ctx, row.runId, row.chatId, {
        type: "item",
        item: {
          id: row.itemId,
          kind: "approval",
          approvalId: row.id,
          approvalKind: row.kind,
          title: row.title,
          detail: row.detail,
          decision: "expired",
          status: "completed",
          startedAt: row.createdAt.toISOString(),
          completedAt: new Date().toISOString(),
        },
      });
    }
    if (expired.length) await publishApp(this.ctx, { type: "approvals" });
  }
}

/** The longest pattern an Always allow rule keeps; a teammate file allows this much. */
const MAX_RULE_PATTERN = 500;

/**
 * Lets a teammate do these without asking, in the caller's transaction. A pattern that isn't a
 * valid rule, or is too long, is skipped, and a rule it already has is kept once.
 */
export async function addApprovalRules(
  db: Queryable,
  teammateId: string,
  rules: readonly { kind: RuleKind; pattern: string }[],
): Promise<void> {
  const values = rules.flatMap(({ kind, pattern }) => {
    const clean = kind === "file_change" ? "" : pattern.trim().replace(/\s+/g, " ");
    // Never shortened: a cut pattern would allow more than the rule did.
    if (clean.length > MAX_RULE_PATTERN || invalidRulePattern(kind, clean)) return [];
    return [{ teammateId, kind, pattern: clean }];
  });
  if (values.length > 0) await db.insert(approvalRules).values(values).onConflictDoNothing();
}
