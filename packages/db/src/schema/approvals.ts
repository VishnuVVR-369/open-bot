// Approvals and the owner's standing approval rules.
import {
  type ApprovalKind,
  type ApprovalStatus,
  type RuleKind,
  VIA_APPS,
  type ViaApp,
} from "@open-bot/domain";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { chats } from "./chats";
import { createdAt, oneOf } from "./columns";
import { runs } from "./runs";
import { teammates } from "./teammates";

export const approvals = pgTable(
  "approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    teammateId: uuid("teammate_id")
      .notNull()
      .references(() => teammates.id, { onDelete: "cascade" }),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ApprovalKind>().notNull(),
    title: text("title").notNull(),
    detail: text("detail").notNull().default(""),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status").$type<ApprovalStatus>().notNull().default("pending"),
    /** Timeline item that shows this approval, so a decision can update it. */
    itemId: text("item_id").notNull(),
    createdAt: createdAt(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** The app the owner decided it from, like ChatGPT; null when decided in open-bot. */
    decidedVia: text("decided_via").$type<ViaApp>(),
  },
  (table) => [
    index("approvals_status_idx").on(table.status, table.createdAt),
    check("approvals_decided_via_check", oneOf(table.decidedVia, VIA_APPS)),
  ],
);

/**
 * "Always allow" rules a teammate follows without asking you: actions in plain words, commands by prefix,
 * or every file change.
 */
export const approvalRules = pgTable(
  "approval_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    teammateId: uuid("teammate_id")
      .notNull()
      .references(() => teammates.id, { onDelete: "cascade" }),
    kind: text("kind").$type<RuleKind>().notNull(),
    /** The action in plain words, or the start of a command. Empty for file changes. */
    pattern: text("pattern").notNull(),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("approval_rules_unique").on(table.teammateId, table.kind, table.pattern)],
);
