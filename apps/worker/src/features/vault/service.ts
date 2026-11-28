import { teammates, purchases, vaultItems, type Queryable } from "@open-bot/db";
import {
  type ApprovalDecision,
  budgetDecision,
  cardHint,
  type CardSecret,
  FIELD_LABEL,
  formatMoney,
  invalidCard,
  type LoginSecret,
  monthStart,
  normalizeDomain,
  normalizeExpiry,
  PURCHASE_WINDOW_MS,
  SPENDING_PURCHASE_STATUSES,
  toCents,
  VAULT_FIELDS,
  type VaultField,
  type VaultKind,
} from "@open-bot/domain";
import { decryptSecret, encryptSecret } from "@open-bot/domain/server";
import { and, desc, eq, gte, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { publishApp, type Context } from "../../context";
import type { RunSession } from "../../runs/session";
import type { ApprovalService } from "../approvals";
import type { VaultItemCreate, VaultItemInput, VaultItemPatch } from "@open-bot/api";
import { WorkerError } from "../../core/errors";

type Item = typeof vaultItems.$inferSelect;

export class VaultError extends WorkerError {
  constructor(message: string) {
    super(400, message);
  }
}

/** A change to the vault you asked for that can't be made; the message says why. */
export class VaultItemError extends WorkerError {}

/** A login's or card's secret, and the hint the vault shows of it, or why it can't be saved. */
function vaultSecret(
  kind: VaultKind,
  fields: Record<string, string>,
  domainInput: string,
): { secret: LoginSecret | CardSecret; hint: string; domain: string | null } {
  if (kind === "login") {
    const domain = normalizeDomain(domainInput);
    if (!domain) throw new VaultItemError(400, "Give the site it's for, like github.com.");
    const username = (fields.username ?? "").trim();
    const password = fields.password ?? "";
    if (!username) throw new VaultItemError(400, "Add the username or email.");
    if (!password) throw new VaultItemError(400, "Add the password.");
    return { secret: { username, password }, hint: username, domain };
  }
  const card: CardSecret = {
    number: (fields.number ?? "").replace(/[\s-]/g, ""),
    expiry: normalizeExpiry(fields.expiry ?? "") ?? fields.expiry ?? "",
    cvc: (fields.cvc ?? "").trim(),
    name: (fields.name ?? "").trim(),
    zip: (fields.zip ?? "").trim(),
  };
  const problem = invalidCard(card);
  if (problem) throw new VaultItemError(400, problem);
  return { secret: card, hint: cardHint(card.number), domain: null };
}

/**
 * An item locked for the rest of the transaction, so two edits at once each keep the other's
 * fields instead of the last one winning.
 */
async function lockedItem(tx: Queryable, itemId: string): Promise<Item> {
  const [existing] = await tx
    .select()
    .from(vaultItems)
    .where(eq(vaultItems.id, itemId))
    .for("update");
  if (!existing) throw new VaultItemError(404, "That item is no longer in the vault.");
  return existing;
}

/** Tie a purchase to the approval that asks you about it. */
export async function askAboutPurchase(
  db: Queryable,
  purchaseId: string,
  approvalId: string,
): Promise<void> {
  await db.update(purchases).set({ approvalId }).where(eq(purchases.id, purchaseId));
}

/**
 * Your decision on a purchase's approval: approved opens its card to the teammate for a while.
 * Returns the purchase, when one was still waiting on it.
 */
export async function decidePurchase(
  db: Queryable,
  approvalId: string,
  decision: ApprovalDecision,
): Promise<typeof purchases.$inferSelect | undefined> {
  const [decided] = await db
    .update(purchases)
    .set({
      status: decision,
      fillableUntil: decision === "approved" ? new Date(Date.now() + PURCHASE_WINDOW_MS) : null,
    })
    .where(and(eq(purchases.approvalId, approvalId), eq(purchases.status, "pending")))
    .returning();
  return decided;
}

/**
 * The vault from a teammate's side: it sees what it may use, fills logins and cards on its screen
 * without reading them, and pays only within its monthly budget.
 */
export class VaultService {
  constructor(
    private readonly ctx: Context,
    private readonly approvals: ApprovalService,
  ) {}

  /**
   * Add a login or card under the id the client made for it. A retry after an answer that never
   * came meets the row the first try made and answers with it (`created: false`), so the item is
   * never added twice. The ids are random UUIDs made by the client, so a row of the same kind under
   * one is that first try, even after it was renamed or moved to another site elsewhere meanwhile;
   * only an item of another kind under it is refused (409). Two tries at once wait on each other's
   * insert. There's one owner per deployment, so an item has no owner of its own to compare.
   */
  async createItem(input: VaultItemCreate): Promise<{ id: string; created: boolean }> {
    const values = this.itemValues(input.kind, input.name, input.domain, input.secret, {});
    const [row] = await this.ctx.db
      .insert(vaultItems)
      .values({ ...values, id: input.id, teammateIds: input.teammateIds })
      .onConflictDoNothing({ target: vaultItems.id })
      .returning({ id: vaultItems.id });
    if (row) {
      await publishApp(this.ctx, { type: "vault" });
      return { id: row.id, created: true };
    }
    const [existing] = await this.ctx.db
      .select({ kind: vaultItems.kind })
      .from(vaultItems)
      .where(eq(vaultItems.id, input.id));
    // Deleted between the insert and this read: a delete leaves nothing behind, so add it again.
    if (!existing) return this.createItem(input);
    if (existing.kind !== input.kind)
      throw new VaultItemError(409, "That vault id was already used for something else.");
    return { id: input.id, created: false };
  }

  /** Save a login or card you entered. Secrets are encrypted here and never sent back. */
  async saveItem(input: VaultItemInput): Promise<{ id: string }> {
    const saved = await this.ctx.db.transaction(async (tx) => {
      if (!input.id) {
        const values = this.itemValues(input.kind, input.name, input.domain, input.secret, {});
        const [row] = await tx
          .insert(vaultItems)
          .values({ ...values, teammateIds: input.teammateIds })
          .returning({ id: vaultItems.id });
        return row!;
      }
      const existing = await lockedItem(tx, input.id);
      if (existing.kind !== input.kind)
        throw new VaultItemError(400, "An item can't change its kind.");
      return this.rewrite(tx, existing, {
        name: input.name,
        domain: input.domain,
        teammateIds: input.teammateIds,
        secret: input.secret,
      });
    });
    await publishApp(this.ctx, { type: "vault" });
    return saved;
  }

  /**
   * Change only the given fields of a saved login or card (the phone's edit, and the web's): an
   * edit made elsewhere meanwhile to any other field stays.
   */
  async patchItem(patch: VaultItemPatch): Promise<{ id: string }> {
    const saved = await this.ctx.db.transaction(async (tx) => {
      const existing = await lockedItem(tx, patch.itemId);
      if (existing.kind === "card" && patch.domain !== undefined)
        throw new VaultItemError(400, "A card has no site.");
      return this.rewrite(tx, existing, {
        name: patch.name ?? existing.name,
        domain: patch.domain ?? existing.domain ?? "",
        teammateIds: patch.teammateIds === undefined ? existing.teammateIds : patch.teammateIds,
        secret: patch.secret ?? {},
      });
    });
    await publishApp(this.ctx, { type: "vault" });
    return saved;
  }

  /** Write a locked item again with its changes merged into what's saved. */
  private async rewrite(
    tx: Queryable,
    existing: Item,
    change: {
      name: string;
      domain: string;
      teammateIds: string[] | null;
      secret: VaultItemInput["secret"];
    },
  ): Promise<{ id: string }> {
    const saved: Record<string, string> = JSON.parse(
      decryptSecret(existing.encrypted, this.ctx.env.ENCRYPTION_KEY),
    );
    const values = this.itemValues(existing.kind, change.name, change.domain, change.secret, saved);
    const [row] = await tx
      .update(vaultItems)
      .set({ ...values, teammateIds: change.teammateIds })
      .where(eq(vaultItems.id, existing.id))
      .returning({ id: vaultItems.id });
    return row!;
  }

  /**
   * An item's columns from its fields, merged into the saved ones. Fields left empty keep what's
   * saved, except the username: the form shows it, so an empty one was cleared.
   */
  private itemValues(
    kind: VaultKind,
    name: string,
    domainInput: string,
    given: VaultItemInput["secret"],
    saved: Record<string, string>,
  ) {
    const fields = { ...saved };
    for (const [field, value] of Object.entries(given))
      if (value.trim() || field === "username") fields[field] = value;
    const { secret, hint, domain } = vaultSecret(kind, fields, domainInput);
    return {
      kind,
      name,
      domain,
      hint,
      encrypted: encryptSecret(JSON.stringify(secret), this.ctx.env.ENCRYPTION_KEY),
    };
  }

  async removeItem(itemId: string): Promise<void> {
    await this.ctx.db.delete(vaultItems).where(eq(vaultItems.id, itemId));
    await publishApp(this.ctx, { type: "vault" });
  }

  /** The items a teammate may use. */
  private async itemsFor(teammateId: string): Promise<Item[]> {
    return this.ctx.db
      .select()
      .from(vaultItems)
      .where(
        or(isNull(vaultItems.teammateIds), sql`${teammateId} = any(${vaultItems.teammateIds})`),
      )
      .orderBy(vaultItems.kind, vaultItems.name);
  }

  private async item(teammateId: string, id: string): Promise<Item> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new VaultError("No vault item with that id.");
    const items = await this.itemsFor(teammateId);
    const item = items.find((entry) => entry.id === id);
    if (!item) throw new VaultError("No vault item with that id that you may use. See vault_list.");
    return item;
  }

  async spentThisMonth(teammateId: string): Promise<number> {
    const [row] = await this.ctx.db
      .select({ total: sql<number>`coalesce(sum(${purchases.amountCents}), 0)::int` })
      .from(purchases)
      .where(
        and(
          eq(purchases.teammateId, teammateId),
          inArray(purchases.status, [...SPENDING_PURCHASE_STATUSES]),
          gte(purchases.createdAt, monthStart()),
        ),
      );
    return row?.total ?? 0;
  }

  /** What the teammate reads from vault_list. No secrets, only what tells items apart. */
  async describe(teammateId: string): Promise<string> {
    const items = await this.itemsFor(teammateId);
    const [teammate] = await this.ctx.db
      .select()
      .from(teammates)
      .where(eq(teammates.id, teammateId));
    const lines: string[] = [];
    const logins = items.filter((item) => item.kind === "login");
    const cards = items.filter((item) => item.kind === "card");
    lines.push(
      logins.length
        ? `Logins (fields: ${VAULT_FIELDS.login.join(", ")}):\n${logins
            .map((item) => `- ${item.name} for ${item.domain} as ${item.hint} (id ${item.id})`)
            .join("\n")}`
        : "Logins: none saved for you.",
    );
    lines.push(
      cards.length
        ? `Cards (fields: ${VAULT_FIELDS.card.join(", ")}; start_purchase first):\n${cards
            .map((item) => `- ${item.name}, ${item.hint} (id ${item.id})`)
            .join("\n")}`
        : "Cards: none saved for you.",
    );
    if (teammate?.monthlyBudgetCents) {
      const spent = await this.spentThisMonth(teammateId);
      lines.push(
        `Budget: ${formatMoney(Math.max(0, teammate.monthlyBudgetCents - spent))} left of ${formatMoney(teammate.monthlyBudgetCents)} this month. Purchases up to ${formatMoney(teammate.autoApproveCents)} go ahead; larger ones ask the user.`,
      );
    } else {
      lines.push("Budget: none, so you can't pay for things.");
    }
    return lines.join("\n\n");
  }

  /** Type one field of an item on the teammate's screen, into whatever has focus. */
  async fill(
    session: RunSession,
    input: { itemId: string; field: string },
  ): Promise<{ label: string; site: string | null }> {
    const item = await this.item(session.teammate.id, input.itemId);
    const fields: readonly string[] = VAULT_FIELDS[item.kind];
    if (!fields.includes(input.field))
      throw new VaultError(`A ${item.kind} has these fields: ${fields.join(", ")}.`);
    const field = input.field as VaultField;
    if (item.kind === "card") {
      const [purchase] = await this.ctx.db
        .select({ id: purchases.id })
        .from(purchases)
        .where(
          and(
            eq(purchases.teammateId, session.teammate.id),
            eq(purchases.cardId, item.id),
            eq(purchases.status, "approved"),
            gt(purchases.fillableUntil, new Date()),
          ),
        )
        .limit(1);
      if (!purchase)
        throw new VaultError(
          "There's no approved purchase for this card right now. Call start_purchase with the amount and the shop first.",
        );
    }
    const secret = JSON.parse(decryptSecret(item.encrypted, this.ctx.env.ENCRYPTION_KEY)) as
      LoginSecret | CardSecret;
    const value = String((secret as unknown as Record<string, string>)[field] ?? "");
    if (!value) throw new VaultError(`The ${FIELD_LABEL[field]} isn't saved for ${item.name}.`);
    const site = item.kind === "login" ? normalizeDomain(item.domain ?? "") : null;
    if (item.kind === "login" && !site)
      throw new VaultError(`${item.name} has no site saved, so it can't be filled.`);
    const result = await this.ctx.computer.fill({ run: session.identity, secret: value, site });
    if (!result.ok)
      throw new VaultError(
        result.code === "user_has_control" ? "You took over this screen" : result.message,
      );
    await this.ctx.db
      .update(vaultItems)
      .set({ lastUsedAt: new Date() })
      .where(eq(vaultItems.id, item.id));
    await publishApp(this.ctx, { type: "vault" });
    return { label: `${item.name} ${FIELD_LABEL[field]}`, site };
  }

  /**
   * Ask to pay with a card: within the budget, small amounts go ahead and larger ones ask you.
   * Returns the purchase and whether the card may be filled now.
   */
  async startPurchase(
    session: RunSession,
    input: {
      cardId: string;
      amount: number | string;
      merchant: string;
      description: string;
      itemId: string;
    },
  ): Promise<{
    id: string;
    status: "approved" | "denied" | "pending";
    /** Whether it asked you, rather than going ahead within the auto-approve amount. */
    asked: boolean;
    message: string;
  }> {
    const card = await this.item(session.teammate.id, input.cardId);
    if (card.kind !== "card") throw new VaultError("That's a login, not a card.");
    const amountCents = toCents(input.amount);
    if (amountCents === null) throw new VaultError("Give the amount in dollars, like 42.50.");
    const merchant = input.merchant.trim().slice(0, 120);
    const description = input.description.trim().slice(0, 500);
    if (!merchant || !description) throw new VaultError("Say where you're buying, and what.");

    const [teammate] = await this.ctx.db
      .select()
      .from(teammates)
      .where(eq(teammates.id, session.teammate.id));
    const decision = budgetDecision({
      budgetCents: teammate?.monthlyBudgetCents ?? null,
      autoApproveCents: teammate?.autoApproveCents ?? 0,
      spentCents: await this.spentThisMonth(session.teammate.id),
      amountCents,
    });
    if (!decision.ok) throw new VaultError(decision.reason);

    const [purchase] = await this.ctx.db
      .insert(purchases)
      .values({
        teammateId: session.teammate.id,
        cardId: card.id,
        runId: session.run.id,
        chatId: session.chat.id,
        amountCents,
        merchant,
        description,
        status: decision.needsApproval ? "pending" : "approved",
        fillableUntil: decision.needsApproval ? null : new Date(Date.now() + PURCHASE_WINDOW_MS),
      })
      .returning();
    await publishApp(this.ctx, { type: "purchases" });
    const title = `Pay ${formatMoney(amountCents)} at ${merchant}`;
    if (!decision.needsApproval)
      return {
        id: purchase!.id,
        status: "approved",
        asked: false,
        message: `Approved within your budget (${formatMoney(decision.leftCents)} left after it). Fill the card with vault_fill in the next 30 minutes, then call finish_purchase.`,
      };

    const answer = await this.approvals.requestPurchase(session, {
      purchaseId: purchase!.id,
      title,
      detail: `${description}\n\nCard: ${card.name} (${card.hint}). ${formatMoney(decision.leftCents)} of the monthly budget is left after it.`,
      itemId: input.itemId,
    });
    if (answer === "approved")
      return {
        id: purchase!.id,
        status: "approved",
        asked: true,
        message:
          "The user approved it. Fill the card with vault_fill in the next 30 minutes, then call finish_purchase.",
      };
    if (answer === "denied")
      return {
        id: purchase!.id,
        status: "denied",
        asked: true,
        message: "The user denied it. Don't buy it; ask what they'd like instead.",
      };
    return {
      id: purchase!.id,
      status: "pending",
      asked: true,
      message:
        "Still waiting for the user to approve it. End your turn and say so; you'll get a message with their decision.",
    };
  }

  /** The teammate says whether checkout went through. Called off purchases don't count. */
  async finishPurchase(
    session: RunSession,
    input: { purchaseId: string; paid: boolean; note: string },
  ): Promise<typeof purchases.$inferSelect> {
    if (!/^[0-9a-f-]{36}$/i.test(input.purchaseId))
      throw new VaultError("No purchase with that id.");
    const [row] = await this.ctx.db
      .update(purchases)
      .set({
        status: input.paid ? "paid" : "not_paid",
        note: input.note.trim().slice(0, 500) || null,
        fillableUntil: null,
      })
      .where(
        and(
          eq(purchases.id, input.purchaseId),
          eq(purchases.teammateId, session.teammate.id),
          inArray(purchases.status, ["approved", "pending"]),
        ),
      )
      .returning();
    if (!row) throw new VaultError("No open purchase of yours with that id.");
    await publishApp(this.ctx, { type: "purchases" });
    return row;
  }

  /** The teammate's recent purchases, newest first. */
  recent(teammateId: string) {
    return this.ctx.db
      .select()
      .from(purchases)
      .where(eq(purchases.teammateId, teammateId))
      .orderBy(desc(purchases.createdAt))
      .limit(20);
  }
}
