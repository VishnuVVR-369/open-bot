import { areas, LOCKS, lockUntilCommit, type Queryable } from "@open-bot/db";
import { type AreaInput, areaInputSchema, MAX_AREAS } from "@open-bot/domain";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { publishApp, type Context } from "../../context";
import { TeammateError } from "./errors";

/**
 * Areas of life that group your teammates (Career, Finance). They only organize the app's lists;
 * putting a teammate in one is `TeammateService.setArea`. Every change takes the areas lock, so
 * an area is never deleted between a teammate being put in it and the write.
 */
export class AreaService {
  constructor(private readonly ctx: Context) {}

  /** Your areas, in your order. */
  list() {
    return this.ctx.db
      .select({ id: areas.id, name: areas.name, emoji: areas.emoji })
      .from(areas)
      .orderBy(asc(areas.position), asc(areas.createdAt));
  }

  async create(input: AreaInput): Promise<{ areaId: string }> {
    const area = parse(input);
    const areaId = await this.ctx.db.transaction(async (tx) => {
      await lockUntilCommit(tx, LOCKS.areas);
      const current = await tx.select({ position: areas.position }).from(areas);
      if (current.length >= MAX_AREAS)
        throw new TeammateError(409, `You can have up to ${MAX_AREAS} areas.`);
      await refuseTaken(tx, area.name);
      const position = Math.max(-1, ...current.map((row) => row.position)) + 1;
      const [row] = await tx
        .insert(areas)
        .values({ ...area, position })
        .returning({ id: areas.id });
      return row!.id;
    });
    await publishApp(this.ctx, { type: "teammates" });
    return { areaId };
  }

  /** Rename an area or change its emoji. */
  async update(areaId: string, input: AreaInput): Promise<void> {
    const area = parse(input);
    await this.ctx.db.transaction(async (tx) => {
      await lockUntilCommit(tx, LOCKS.areas);
      if (!(await areaExists(tx, areaId))) throw gone();
      await refuseTaken(tx, area.name, areaId);
      await tx.update(areas).set(area).where(eq(areas.id, areaId));
    });
    await publishApp(this.ctx, { type: "teammates" });
  }

  /**
   * Put the areas in this order. Areas left out (one added on another device meanwhile) keep
   * their order after the given ones, and ids that aren't areas any more are skipped.
   */
  async reorder(areaIds: readonly string[]): Promise<void> {
    await this.ctx.db.transaction(async (tx) => {
      await lockUntilCommit(tx, LOCKS.areas);
      const current = await tx
        .select({ id: areas.id, position: areas.position })
        .from(areas)
        .orderBy(asc(areas.position), asc(areas.createdAt));
      const known = new Set(current.map((row) => row.id));
      const given = [...new Set(areaIds)].filter((id) => known.has(id));
      const order = [...given, ...current.map((row) => row.id).filter((id) => !given.includes(id))];
      // Only the rows that move, so a reorder that changes nothing writes nothing.
      for (const [position, id] of order.entries())
        if (current.find((row) => row.id === id)!.position !== position)
          await tx.update(areas).set({ position }).where(eq(areas.id, id));
    });
    await publishApp(this.ctx, { type: "teammates" });
  }

  /** Delete an area; its teammates stay, in no area. Deleting one already gone succeeds. */
  async remove(areaId: string): Promise<void> {
    await this.ctx.db.transaction(async (tx) => {
      await lockUntilCommit(tx, LOCKS.areas);
      // The foreign key takes its teammates out of it (`on delete set null`).
      await tx.delete(areas).where(eq(areas.id, areaId));
    });
    await publishApp(this.ctx, { type: "teammates" });
  }
}

/**
 * Whether the area exists, under the areas lock the caller holds: a teammate put in it then can't
 * land in an area deleted meanwhile.
 */
export async function requireArea(tx: Queryable, areaId: string): Promise<void> {
  if (!(await areaExists(tx, areaId))) throw gone();
}

/** Whether the area exists; read under the areas lock, as `requireArea` is. */
export async function areaExists(tx: Queryable, areaId: string): Promise<boolean> {
  const [row] = await tx.select({ id: areas.id }).from(areas).where(eq(areas.id, areaId)).limit(1);
  return row !== undefined;
}

function parse(input: AreaInput): AreaInput {
  const parsed = areaInputSchema.safeParse(input);
  if (!parsed.success) throw new TeammateError(400, parsed.error.issues[0]!.message);
  return parsed.data;
}

/**
 * Refuses a name another area has, compared as the unique index on `lower(name)` compares them,
 * so the friendly message and the database never disagree. `except` is the area being renamed.
 */
async function refuseTaken(tx: Queryable, name: string, except?: string) {
  const same = sql`lower(${areas.name}) = lower(${name})`;
  const [taken] = await tx
    .select({ name: areas.name })
    .from(areas)
    .where(except ? and(same, ne(areas.id, except)) : same)
    .limit(1);
  if (taken) throw new TeammateError(409, `You already have an area called ${taken.name}.`);
}

function gone() {
  return new TeammateError(404, "That area no longer exists.");
}
