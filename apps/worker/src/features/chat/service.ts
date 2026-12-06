import { toMessageView, type MessageView, type SendMessageInput } from "@open-bot/api";
import {
  teammates,
  chatMembers,
  chats,
  LOCKS,
  lockUntilCommit,
  messages,
  runs,
  sameJson,
  uploads,
  type Queryable,
  type Tx,
} from "@open-bot/db";
import { listOrder, VIA_APP_NAMES, type ViaApp } from "@open-bot/domain";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, min, sql } from "drizzle-orm";
import { publishApp, type Context } from "../../context";
import { errorMessage } from "../../logger";
import { WorkerError } from "../../core/errors";

/**
 * Chats, who is in them, and the messages you send: this module owns those tables (see
 * packages/db/src/owners.ts). Other worker code changes them through the functions here, which
 * take the caller's transaction where the change belongs with one of its own.
 */

/** A chat change that can't be made as asked; the message says why. */
export class ChatError extends WorkerError {}

type Message = typeof messages.$inferSelect;
type NewChat = Pick<
  typeof chats.$inferInsert,
  "kind" | "title" | "titled" | "main" | "position"
> & {
  /** The teammate of a direct, scheduled, inbox or helper chat. */
  teammateId?: string;
};

/** Save a chat. Tell the app (`chats`) once the caller's transaction commits. */
export async function addChat(db: Queryable, { teammateId, ...chat }: NewChat): Promise<string> {
  const [row] = await db
    .insert(chats)
    .values({ ...chat, teammateId: teammateId ?? null })
    .returning({ id: chats.id });
  return row!.id;
}

/** The teammate's open main chat, if it has one. */
async function openMain(db: Queryable, teammateId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: chats.id })
    .from(chats)
    .where(and(eq(chats.teammateId, teammateId), eq(chats.main, true), isNull(chats.archivedAt)));
  return row?.id ?? null;
}

/**
 * Give the teammate a main chat if it has none open: its most recently active open direct chat,
 * or, with `create`, a new one. Takes the caller's transaction and the teammate's main chat lock.
 * Returns the main chat and whether it changed, or null when there's none to give.
 */
async function ensureMain(
  tx: Tx,
  teammateId: string,
  { create }: { create: boolean },
): Promise<{ id: string; changed: boolean } | null> {
  await lockUntilCommit(tx, LOCKS.mainChat(teammateId));
  const current = await openMain(tx, teammateId);
  if (current) return { id: current, changed: false };
  const [next] = await tx
    .select({ id: chats.id })
    .from(chats)
    .where(
      and(eq(chats.teammateId, teammateId), eq(chats.kind, "direct"), isNull(chats.archivedAt)),
    )
    .orderBy(desc(chats.lastActivityAt), desc(chats.createdAt))
    .limit(1);
  if (next) {
    await tx.update(chats).set({ main: true }).where(eq(chats.id, next.id));
    return { id: next.id, changed: true };
  }
  if (!create) return null;
  const [teammate] = await tx
    .select({ name: teammates.name, archivedAt: teammates.archivedAt })
    .from(teammates)
    .where(eq(teammates.id, teammateId));
  if (!teammate || teammate.archivedAt)
    throw new ChatError(404, "That teammate no longer exists or is archived.");
  const id = await addChat(tx, {
    kind: "direct",
    title: teammate.name,
    teammateId,
    main: true,
  });
  return { id, changed: true };
}

/**
 * The teammate's main chat, where work that isn't started from a chat arrives: automations, emails,
 * tasks, questions from teammates. A teammate without one open gets its most recently active
 * direct chat, or a new one.
 */
export async function mainChat(ctx: Context, teammateId: string): Promise<string> {
  const current = await openMain(ctx.db, teammateId);
  if (current) return current;
  const result = await ctx.db.transaction((tx) => ensureMain(tx, teammateId, { create: true }));
  if (result!.changed) await publishApp(ctx, { type: "chats" });
  return result!.id;
}

/** Each teammate's open main chat, to show and link to, by teammate. */
export async function shownMainChats(
  db: Queryable,
  teammateIds?: string[],
): Promise<Map<string, string>> {
  const rows = await db
    .select({ teammateId: chats.teammateId, id: chats.id })
    .from(chats)
    .where(
      and(
        eq(chats.main, true),
        isNull(chats.archivedAt),
        teammateIds ? inArray(chats.teammateId, teammateIds) : undefined,
      ),
    );
  return new Map(rows.map((row) => [row.teammateId!, row.id]));
}

/** A renamed teammate's direct chats follow its name, unless they have a title of their own. */
export async function renameDirectChats(tx: Tx, teammateId: string, name: string) {
  await tx
    .update(chats)
    .set({ title: name })
    .where(
      and(eq(chats.teammateId, teammateId), eq(chats.kind, "direct"), eq(chats.titled, false)),
    );
}

/** Archive every chat of an archived teammate. */
export async function archiveChatsOf(tx: Tx, teammateId: string, at: Date) {
  await tx
    .update(chats)
    .set({ archivedAt: at, main: false })
    .where(and(eq(chats.teammateId, teammateId), isNull(chats.archivedAt)));
}

/** Something happened in the chat, so it moves up the list. */
export async function touchChat(db: Queryable, chatId: string) {
  await db.update(chats).set({ lastActivityAt: new Date() }).where(eq(chats.id, chatId));
}

/** Title a chat that has no title of its own yet. False when it has one. */
export async function titleChat(db: Queryable, chatId: string, title: string): Promise<boolean> {
  const rows = await db
    .update(chats)
    .set({ title, titled: true })
    .where(and(eq(chats.id, chatId), eq(chats.titled, false)))
    .returning({ id: chats.id });
  return rows.length > 0;
}

/**
 * Save a message you wrote, once per `clientId`: a message with that id already saved comes back
 * as it is, for the caller to compare. The caller dispatches it.
 */
export async function saveUserMessage(
  db: Queryable,
  values: Omit<typeof messages.$inferInsert, "role" | "id" | "dispatchStatus">,
): Promise<{ message: Message; saved: boolean }> {
  const [row] = await db
    .insert(messages)
    .values({ ...values, role: "user" })
    .onConflictDoNothing({ target: messages.clientId })
    .returning();
  if (row) return { message: row, saved: true };
  const [existing] = values.clientId
    ? await db.select().from(messages).where(eq(messages.clientId, values.clientId))
    : [];
  if (!existing) throw new Error("The message was neither saved nor found.");
  return { message: existing, saved: false };
}

/** The message joined a running turn. */
export async function markSteered(db: Queryable, messageId: string, runId: string) {
  await db.update(messages).set({ steeredRunId: runId }).where(eq(messages.id, messageId));
}

/** The message went to every teammate it's for. True the first time, when it was still pending. */
export async function markDispatched(db: Queryable, messageId: string): Promise<boolean> {
  const rows = await db
    .update(messages)
    .set({ dispatchStatus: "dispatched" })
    .where(and(eq(messages.id, messageId), eq(messages.dispatchStatus, "pending")))
    .returning({ id: messages.id });
  return rows.length > 0;
}

/** Attachments must be uploads that finished, so a teammate never gets half a file. */
async function checkAttachments(tx: Tx, attachments: SendMessageInput["attachments"]) {
  if (attachments.length === 0) return;
  await lockUntilCommit(tx, ...attachments.map((attachment) => LOCKS.upload(attachment.path)));
  const rows = await tx
    .select()
    .from(uploads)
    .where(
      inArray(
        uploads.path,
        attachments.map((attachment) => attachment.path),
      ),
    );
  for (const attachment of attachments) {
    const upload = rows.find((row) => row.path === attachment.path);
    if (!upload || upload.status !== "complete")
      throw new ChatError(400, `${attachment.name} didn't finish uploading. Attach it again.`);
    if (upload.size !== attachment.size || upload.name !== attachment.name)
      throw new ChatError(400, `${attachment.name} doesn't match what was uploaded.`);
  }
}

/** Another app's messages in the last hour must be under its limit; a retry never counts. */
async function checkViaLimit(tx: Tx, via: ViaApp) {
  await lockUntilCommit(tx, LOCKS.viaMessages);
  const [recent] = await tx
    .select({ value: count() })
    .from(messages)
    // The database's clock, as `created_at` is. `statement_timestamp()`, not `now()`: the
    // transaction may have waited for the lock, and `now()` is when it began.
    .where(
      and(
        isNotNull(messages.via),
        gte(messages.createdAt, sql`statement_timestamp() - interval '1 hour'`),
      ),
    );
  if ((recent?.value ?? 0) >= VIA_MESSAGES_PER_HOUR)
    throw new ChatError(
      429,
      `${VIA_APP_NAMES[via]} already sent ${VIA_MESSAGES_PER_HOUR} messages to teammates in the last hour, the most it can. Try again later, or send it in open-bot.`,
    );
}

/** A reused message id. */
export const REUSED_ID = "That message id was already used for another message.";

/**
 * Another app, like ChatGPT, can send at most this many messages an hour, so a loop or an
 * instruction planted in what it reads can't start runs without end.
 */
export const VIA_MESSAGES_PER_HOUR = 30;

export class ChatService {
  constructor(
    private readonly ctx: Context,
    /** Deliver a saved message to the teammates it's for (the executor). Safe to call again. */
    private readonly dispatch: (messageId: string) => Promise<void>,
  ) {}

  async newDirect(teammateId: string): Promise<{ chatId: string }> {
    const chatId = await this.ctx.db.transaction(async (tx) => {
      const [teammate] = await tx
        .select({ name: teammates.name })
        .from(teammates)
        .where(eq(teammates.id, teammateId));
      if (!teammate) throw new ChatError(404, "That teammate no longer exists.");
      await lockUntilCommit(tx, LOCKS.mainChat(teammateId));
      // The first open direct chat is the main one.
      const main = !(await openMain(tx, teammateId));
      return addChat(tx, { kind: "direct", title: teammate.name, teammateId, main });
    });
    await publishApp(this.ctx, { type: "chats" });
    return { chatId };
  }

  /** The teammate's main chat, made if it has none open; calls at once get the same chat. */
  async mainChat(teammateId: string): Promise<{ chatId: string }> {
    return { chatId: await mainChat(this.ctx, teammateId) };
  }

  async createGroup(title: string, teammateIds: string[]): Promise<{ chatId: string }> {
    const unique = [...new Set(teammateIds)];
    if (unique.length < 2) throw new ChatError(400, "Pick at least two teammates.");
    const found = await this.ctx.db
      .select({ id: teammates.id })
      .from(teammates)
      .where(and(inArray(teammates.id, unique), isNull(teammates.archivedAt)));
    if (found.length !== unique.length)
      throw new ChatError(404, "One of those teammates no longer exists.");
    const chatId = await this.ctx.db.transaction(async (tx) => {
      await lockUntilCommit(tx, LOCKS.groupChats);
      // On top of your group chats, archived ones too, so it never shares a place.
      const [top] = await tx
        .select({ first: min(chats.position) })
        .from(chats)
        .where(eq(chats.kind, "group"));
      const position = (top?.first ?? 0) - 1;
      const id = await addChat(tx, { kind: "group", title, titled: true, position });
      await tx.insert(chatMembers).values(unique.map((teammateId) => ({ chatId: id, teammateId })));
      return id;
    });
    await publishApp(this.ctx, { type: "chats" });
    return { chatId };
  }

  /**
   * Put your open group chats in this order. Ones left out (one added on another device
   * meanwhile) keep their order after the given ones, and other ids are skipped.
   */
  async reorderGroups(chatIds: readonly string[]): Promise<void> {
    await this.ctx.db.transaction(async (tx) => {
      await lockUntilCommit(tx, LOCKS.groupChats);
      const current = await tx
        .select({ id: chats.id, position: chats.position })
        .from(chats)
        .where(and(eq(chats.kind, "group"), isNull(chats.archivedAt)))
        .orderBy(asc(chats.position), desc(chats.createdAt));
      const rows = new Map(current.map((row) => [row.id, row.position]));
      const order = listOrder(
        current.map((row) => row.id),
        chatIds.filter((id) => rows.has(id)),
      );
      // Only the rows that move, so an order that changes nothing writes nothing.
      for (const [position, id] of order.entries())
        if (rows.get(id) !== position)
          await tx.update(chats).set({ position }).where(eq(chats.id, id));
    });
    await publishApp(this.ctx, { type: "chats" });
  }

  private async change(chatId: string, values: Partial<typeof chats.$inferInsert>) {
    const [chat] = await this.ctx.db
      .update(chats)
      .set(values)
      .where(eq(chats.id, chatId))
      .returning({ id: chats.id });
    if (!chat) throw new ChatError(404, "That chat no longer exists.");
  }

  async rename(chatId: string, title: string) {
    await this.change(chatId, { title, titled: true });
    await publishApp(this.ctx, { type: "chats" });
  }

  /**
   * Read a chat in the caller's transaction, after taking its teammate's main chat lock, so
   * archiving it and making it the main chat happen one at a time.
   */
  private async lockedChat(tx: Tx, chatId: string) {
    const read = () =>
      tx
        .select({ teammateId: chats.teammateId, kind: chats.kind, archivedAt: chats.archivedAt })
        .from(chats)
        .where(eq(chats.id, chatId))
        .then((rows) => rows[0]);
    const chat = await read();
    if (!chat) throw new ChatError(404, "That chat no longer exists.");
    if (chat.kind !== "direct" || !chat.teammateId) return chat;
    // A chat's teammate never changes, so the lock read before it is the right one.
    await lockUntilCommit(tx, LOCKS.mainChat(chat.teammateId));
    return (await read())!;
  }

  /** Archive a chat. A main chat hands its role to the teammate's most recently active direct chat. */
  async archive(chatId: string) {
    await this.ctx.db.transaction(async (tx) => {
      const chat = await this.lockedChat(tx, chatId);
      await tx
        .update(chats)
        .set({ archivedAt: new Date(), main: false })
        .where(eq(chats.id, chatId));
      if (chat.kind === "direct" && chat.teammateId)
        await ensureMain(tx, chat.teammateId, { create: false });
    });
    await publishApp(this.ctx, { type: "chats" });
  }

  /** Make a direct chat its teammate's main chat. */
  async makeMain(chatId: string) {
    await this.ctx.db.transaction(async (tx) => {
      const chat = await this.lockedChat(tx, chatId);
      if (chat.kind !== "direct" || !chat.teammateId)
        throw new ChatError(400, "Only a chat with one teammate can be its main chat.");
      if (chat.archivedAt) throw new ChatError(400, "That chat is archived.");
      await tx
        .update(chats)
        .set({ main: false })
        .where(and(eq(chats.teammateId, chat.teammateId), eq(chats.main, true)));
      await tx.update(chats).set({ main: true }).where(eq(chats.id, chatId));
    });
    await publishApp(this.ctx, { type: "chats" });
  }

  /** You've seen the chat: what teammates said in it isn't unread anymore, on any device. */
  async markRead(chatId: string) {
    const [before] = await this.ctx.db
      .select({
        readAt: chats.readAt,
        lastReply:
          sql<Date | null>`(select max(${runs.completedAt}) from ${runs} where ${runs.chatId} = ${chats.id} and ${runs.status} in ('completed', 'failed') and not ${runs.quiet})`.mapWith(
            (value: string | Date | null) => (value === null ? null : new Date(value)),
          ),
      })
      .from(chats)
      .where(eq(chats.id, chatId));
    if (!before) throw new ChatError(404, "That chat no longer exists.");
    await this.change(chatId, { readAt: new Date() });
    // Only lists that showed it as unread need to change.
    if (before.lastReply && before.lastReply > before.readAt)
      await publishApp(this.ctx, { type: "chats" });
  }

  /**
   * Save a message you sent, then deliver it. Saving is what counts: if delivery fails, the
   * executor delivers pending messages itself. A retry with the same client id returns the saved
   * message and delivers it again, which is safe.
   */
  async send(input: SendMessageInput & { via: ViaApp | null }): Promise<MessageView> {
    const text = input.text.trim();
    if (!text && input.attachments.length === 0) throw new ChatError(400, "Write a message first.");
    const values = {
      clientId: input.clientId,
      chatId: input.chatId,
      text: text || "(See the attached files.)",
      attachments: input.attachments,
      mentions: input.mentions,
      via: input.via,
    };
    // The row's jsonb comes back with its object keys in Postgres's order, not the sender's.
    const same = (row: Message) =>
      row.chatId === values.chatId &&
      row.role === "user" &&
      row.via === values.via &&
      row.text === values.text &&
      sameJson(row.attachments, values.attachments) &&
      sameJson(row.mentions, values.mentions);

    const row = await this.ctx.db.transaction(async (tx) => {
      // A retry: the message is saved already.
      const [saved] = await tx.select().from(messages).where(eq(messages.clientId, input.clientId));
      if (saved) {
        if (!same(saved)) throw new ChatError(409, REUSED_ID);
        return saved;
      }
      const [chat] = await tx
        .select({ id: chats.id, archivedAt: chats.archivedAt })
        .from(chats)
        .where(eq(chats.id, input.chatId));
      if (!chat) throw new ChatError(404, "That chat no longer exists.");
      // Nobody reads an archived chat: a message sent there (from a phone's outbox, or a tab
      // still open on it) would start work no one sees. One saved before it was archived is
      // returned above, as any retry is.
      if (chat.archivedAt) throw new ChatError(404, "That chat is archived.");
      await checkAttachments(tx, values.attachments);
      if (values.via) await checkViaLimit(tx, values.via);
      // The same send, arriving twice at once: the other one saved it.
      const { message } = await saveUserMessage(tx, values);
      if (!same(message)) throw new ChatError(409, REUSED_ID);
      return message;
    });

    if (row.dispatchStatus === "pending") await this.deliver(row.id);
    return toMessageView(row);
  }

  /** Deliver a saved message; a failure is retried by the executor, which finds it pending. */
  async deliver(messageId: string) {
    await this.dispatch(messageId).catch((error: unknown) =>
      this.ctx.log.warn("dispatch deferred to the reconciler", {
        messageId,
        error: errorMessage(error),
      }),
    );
  }
}
