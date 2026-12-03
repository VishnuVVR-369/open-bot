// Teammates.
import { type Autonomy } from "@open-bot/domain";
import { sql } from "drizzle-orm";
import { boolean, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, updatedAt } from "./columns";

/**
 * Areas of life (Career, Finance) that group your teammates in the app's lists. Names are unique
 * however they're capitalized; `position` is the order you put them in.
 */
export const areas = pgTable(
  "areas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    emoji: text("emoji").notNull().default(""),
    position: integer("position").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("areas_name_unique").on(sql`lower(${table.name})`)],
);

export const teammates = pgTable(
  "teammates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    role: text("role").notNull(),
    instructions: text("instructions").notNull().default(""),
    color: text("color").notNull(),
    emoji: text("emoji").notNull().default(""),
    autonomy: text("autonomy").$type<Autonomy>().notNull().default("risky"),
    model: text("model").notNull().default("gpt-6.1-sol"),
    reasoningEffort: text("reasoning_effort").notNull().default("medium"),
    isLead: boolean("is_lead").notNull().default(false),
    /** The area it's grouped under; none when null, or once the area is deleted. */
    areaId: uuid("area_id").references(() => areas.id, { onDelete: "set null" }),
    /**
     * Where it sits in its list (its area's, or the one of teammates in no area), lowest first.
     * Only the order inside a list counts, so positions may have gaps and repeat across lists.
     * A new teammate goes last in its list (`endOfList` in the worker).
     */
    position: integer("position").notNull().default(0),
    /** What it may spend from the vault's cards each month, in cents. Null: it can't pay. */
    monthlyBudgetCents: integer("monthly_budget_cents"),
    /** Purchases up to this go ahead without asking you; larger ones ask. */
    autoApproveCents: integer("auto_approve_cents").notNull().default(0),
    /** When a lesson was last added or removed, so chats already going hear about it. */
    lessonsChangedAt: timestamp("lessons_changed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("teammates_slug_unique").on(table.slug)],
);

/**
 * A teammate made as a copy of another, under the id the app chose for it before asking, so the
 * same ask sent again after a lost answer finds this copy instead of making a second one.
 * `memoryCopiedAt` is when the original's memory came along: null with `copyMemory` means it
 * hasn't yet (it failed, or the first ask is still copying it), so a retry copies it again.
 */
export const teammateCopies = pgTable("teammate_copies", {
  teammateId: uuid("teammate_id")
    .primaryKey()
    .references(() => teammates.id, { onDelete: "cascade" }),
  sourceId: uuid("source_id")
    .notNull()
    .references(() => teammates.id, { onDelete: "cascade" }),
  copyMemory: boolean("copy_memory").notNull(),
  memoryCopiedAt: timestamp("memory_copied_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/**
 * Helper chats hold a swarm helper's work; they don't show in your chat lists. A teammate's inbox chat
 * is where the emails it gets arrive.
 */
