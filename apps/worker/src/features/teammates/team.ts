import { chatMembers, chats, type Queryable, teammateCopies, teammates } from "@open-bot/db";
import { and, asc, desc, eq, isNull, max } from "drizzle-orm";
import type { Teammate } from "../../core/db-types";
import { TeammateError } from "./errors";

/** Reads of the team that the service and other features share. Writes stay in `service.ts`. */

/** Teammates on the team now, oldest first; with `inChat`, only that group chat's members. */
export async function activeTeammates(
  db: Queryable,
  { inChat }: { inChat?: string } = {},
): Promise<{ id: string; name: string; slug: string }[]> {
  const columns = { id: teammates.id, name: teammates.name, slug: teammates.slug };
  if (!inChat)
    return db
      .select(columns)
      .from(teammates)
      .where(isNull(teammates.archivedAt))
      .orderBy(asc(teammates.createdAt));
  return db
    .select(columns)
    .from(chatMembers)
    .innerJoin(teammates, eq(teammates.id, chatMembers.teammateId))
    .where(and(eq(chatMembers.chatId, inChat), isNull(teammates.archivedAt)))
    .orderBy(asc(teammates.createdAt));
}

/** The position after every teammate in this area's list (none with null): a teammate put there goes last. */
export async function endOfList(db: Queryable, areaId: string | null): Promise<number> {
  const [row] = await db
    .select({ last: max(teammates.position) })
    .from(teammates)
    .where(areaId ? eq(teammates.areaId, areaId) : isNull(teammates.areaId));
  return (row?.last ?? -1) + 1;
}

/** A copy of a teammate: which one it was made from, and whether its memory came along. */
export type CopyRecord = typeof teammateCopies.$inferSelect;

export const COPY_ID_TAKEN =
  "That id is already another teammate's. Duplicate again with a new one.";

/**
 * The copy of `from` made under `copyId` by an earlier ask, with its chat, or null if there's
 * none yet. An id another teammate has, or a copy of someone else, is refused.
 */
export async function madeCopy(
  tx: Queryable,
  copyId: string,
  from: string,
): Promise<{ teammate: Teammate; chatId: string; copy: CopyRecord } | null> {
  const [row] = await tx
    .select({ teammate: teammates, copy: teammateCopies })
    .from(teammates)
    .leftJoin(teammateCopies, eq(teammateCopies.teammateId, teammates.id))
    .where(eq(teammates.id, copyId));
  if (!row) return null;
  if (row.copy?.sourceId !== from) throw new TeammateError(409, COPY_ID_TAKEN);
  if (row.teammate.archivedAt)
    throw new TeammateError(404, "That copy was made, and has been archived since.");
  // Its main chat, or the direct chat that took that role over when it was archived.
  const [chat] = await tx
    .select({ id: chats.id })
    .from(chats)
    .where(and(eq(chats.teammateId, copyId), eq(chats.kind, "direct")))
    .orderBy(desc(chats.main), asc(chats.createdAt))
    .limit(1);
  if (!chat) throw new TeammateError(404, "That copy has no chat any more.");
  return { teammate: row.teammate, chatId: chat.id, copy: row.copy };
}
