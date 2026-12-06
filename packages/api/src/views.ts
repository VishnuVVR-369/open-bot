import {
  accountActionPreviewSchema,
  approvalKindSchema,
  approvalStatusSchema,
  authModeSchema,
  autonomySchema,
  chatKindSchema,
  messageRoleSchema,
  ruleKindSchema,
  runRatingSchema,
  runLaneSchema,
  runStatusSchema,
  type RunTimelineState,
  type ViaApp,
  runTriggerSchema,
  runWaitSchema,
  swarmTaskStateSchema,
  uploadStatusSchema,
  viaAppSchema,
} from "@open-bot/domain";
import { z } from "zod";

/**
 * What the API returns, as zod schemas. The web app's view types for these come from here, so the
 * web and the phone always read the same shapes.
 */

const isoDate = z.string();

export const teammateSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  role: z.string(),
  color: z.string(),
  emoji: z.string(),
  autonomy: autonomySchema,
  isLead: z.boolean(),
  /** The area of life it's grouped under (`areas.list`), or null for none. */
  areaId: z.string().nullable(),
  /** The teammate's main chat, where work that isn't started from a chat arrives. */
  directChatId: z.string().nullable(),
  /** When they last worked: their latest run's finish, or its start while it's still going. Null if they never have. */
  lastActiveAt: isoDate.nullable(),
  activeRun: z
    .object({
      id: z.string(),
      chatId: z.string(),
      status: runStatusSchema,
      waitingFor: runWaitSchema.nullable(),
    })
    .nullable(),
});
export type TeammateSummary = z.infer<typeof teammateSummarySchema>;

export const chatSummarySchema = z.object({
  id: z.string(),
  kind: chatKindSchema,
  title: z.string(),
  teammateId: z.string().nullable(),
  /** The teammate's main chat, where work that isn't started from a chat arrives. */
  main: z.boolean(),
  memberIds: z.array(z.string()),
  /** Where a group chat sits among your group chats, lowest first; null for every other chat. */
  position: z.number().int().nullable(),
  lastActivityAt: isoDate,
  active: z.boolean(),
  /** A teammate replied since you last looked at the chat, here or on another device. */
  unread: z.boolean(),
  /** The latest thing said in the chat, on one line: by a teammate, or by you (`teammateId` null). */
  preview: z.object({ text: z.string(), teammateId: z.string().nullable() }).nullable(),
});
export type ChatSummary = z.infer<typeof chatSummarySchema>;

export const attachmentSchema = z.object({
  name: z.string().max(255),
  path: z.string().max(1000),
  mime: z.string().max(255),
  size: z.number().int().nonnegative(),
});
export type Attachment = z.infer<typeof attachmentSchema>;

export const messageViewSchema = z.object({
  id: z.string(),
  /**
   * The id the sender gave the message (`chats.send`), so the app that sent it can match it to
   * what it showed while sending; null for messages that had none.
   */
  clientId: z.string().nullable(),
  role: messageRoleSchema,
  text: z.string(),
  attachments: z.array(attachmentSchema),
  mentions: z.array(z.string()),
  steeredRunId: z.string().nullable(),
  /** Your feedback on this reply, asking the teammate to do it again. */
  redoOfRunId: z.string().nullable(),
  /** The app you sent it from, like ChatGPT; absent when you sent it in open-bot. */
  via: viaAppSchema.optional(),
  createdAt: isoDate,
});
export type MessageView = z.infer<typeof messageViewSchema>;

/** A saved message as the apps show it. */
export function toMessageView(
  row: Omit<MessageView, "createdAt" | "via"> & { createdAt: Date; via: ViaApp | null },
): MessageView {
  return {
    id: row.id,
    clientId: row.clientId,
    role: row.role,
    text: row.text,
    attachments: row.attachments,
    mentions: row.mentions,
    steeredRunId: row.steeredRunId,
    redoOfRunId: row.redoOfRunId,
    ...(row.via ? { via: row.via } : {}),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * A run's timeline, folded from its run events by `applyRunEvent` in `@open-bot/domain`. The
 * worker writes these items and the shared types describe them, so they're passed through as is.
 */
const timelineSchema = z.custom<RunTimelineState>(
  (value) =>
    typeof value === "object" &&
    value !== null &&
    "status" in value &&
    Array.isArray((value as { items?: unknown }).items),
);

export const runViewSchema = z.object({
  lane: runLaneSchema,
  id: z.string(),
  teammateId: z.string(),
  trigger: runTriggerSchema,
  messageId: z.string().nullable(),
  parentRunId: z.string().nullable(),
  /** For handoffs, questions and answers: the teammate this run came from. */
  fromTeammateId: z.string().nullable(),
  /** How the run reached the model; null before it started. */
  authMode: authModeSchema.nullable(),
  scheduleTitle: z.string().nullable(),
  /** The watch or webhook that started the run. */
  triggerTitle: z.string().nullable(),
  /** For runs an automation started: what the teammate was given. */
  automationPrompt: z.string().nullable(),
  /** Your thumbs up or down on the reply. */
  rating: runRatingSchema.nullable(),
  /**
   * Tokens and cost of the run, once the model reported them. `estimated` when some of it is an
   * estimate: an API key request ended without reporting its usage.
   */
  usage: z
    .object({ tokens: z.number(), costMicros: z.number(), estimated: z.boolean() })
    .nullable(),
  createdAt: isoDate,
  startedAt: isoDate.nullable(),
  completedAt: isoDate.nullable(),
  timeline: timelineSchema,
});
export type RunView = z.infer<typeof runViewSchema>;

export const chatEntrySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message"), at: isoDate, message: messageViewSchema }),
  z.object({ type: z.literal("run"), at: isoDate, run: runViewSchema }),
]);
export type ChatEntry = z.infer<typeof chatEntrySchema>;

export const chatDataSchema = z.object({
  chat: chatSummarySchema,
  members: z.array(teammateSummarySchema),
  entries: z.array(chatEntrySchema),
  /**
   * This page's chat-wide event checkpoint. Runs retained from other pages may still need replay
   * from their earlier checkpoints.
   */
  cursor: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  /** For a swarm helper's chat: the screen it works on and the swarm it's part of. */
  helper: z
    .object({
      screenId: z.string(),
      state: swarmTaskStateSchema,
      swarmTitle: z.string(),
      swarmChatId: z.string(),
      swarmRunId: z.string(),
    })
    .nullable(),
});
export type ChatData = z.infer<typeof chatDataSchema>;

export const approvalViewSchema = z.object({
  id: z.string(),
  runId: z.string(),
  teammateId: z.string(),
  chatId: z.string(),
  kind: approvalKindSchema,
  /** What "always allow" matches: the raw command, or a kind of action like "Create teammates". */
  subject: z.string().nullable(),
  /** Asked about every time, like giving a teammate access; no "always allow". */
  askEveryTime: z.boolean(),
  title: z.string(),
  detail: z.string(),
  /** For an action on one of your accounts: what will happen, exactly. */
  preview: accountActionPreviewSchema.nullable(),
  status: approvalStatusSchema,
  createdAt: isoDate,
  decidedAt: isoDate.nullable(),
  /** The app you decided it from, like ChatGPT; absent when decided in open-bot or undecided. */
  decidedVia: viaAppSchema.optional(),
});
export type ApprovalView = z.infer<typeof approvalViewSchema>;

/** Something a teammate may do without asking, from "Always allow" on an approval. */
export const approvalRuleSchema = z.object({
  id: z.string(),
  teammateId: z.string(),
  kind: ruleKindSchema,
  /** The start of a command, or an action in plain words. Empty for file changes. */
  pattern: z.string(),
  createdAt: isoDate,
});
export type ApprovalRule = z.infer<typeof approvalRuleSchema>;

export const notificationViewSchema = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  body: z.string(),
  teammateId: z.string().nullable(),
  chatId: z.string().nullable(),
  runId: z.string().nullable(),
  /** The page it's about, when a teammate published one: opening the notification opens it. */
  pageId: z.string().nullable(),
  readAt: isoDate.nullable(),
  createdAt: isoDate,
});
export type NotificationView = z.infer<typeof notificationViewSchema>;

/** A teammate's turn, as Home lists it. */
export const activityItemSchema = z.object({
  runId: z.string(),
  chatId: z.string(),
  chatKind: chatKindSchema,
  chatTitle: z.string(),
  teammateId: z.string(),
  trigger: runTriggerSchema,
  status: runStatusSchema,
  /** The reply, or why it failed, in Markdown. */
  preview: z.string().nullable(),
  createdAt: isoDate,
  /** The automation that started this work, if any. */
  automationTitle: z.string().nullable().default(null),
});
export type ActivityItem = z.infer<typeof activityItemSchema>;

/** Something a teammate finished while you were away. */
export const briefingItemSchema = activityItemSchema.extend({
  completedAt: isoDate,
});
export type BriefingItem = z.infer<typeof briefingItemSchema>;

export const takeoverRequestSchema = z.object({
  id: z.string(),
  /** The screen to take over: the requesting teammate's. */
  screenId: z.string(),
  teammateId: z.string().nullable(),
  teammateName: z.string(),
  reason: z.string(),
  chatId: z.string().nullable(),
  createdAt: isoDate,
});
export type TakeoverRequest = z.infer<typeof takeoverRequestSchema>;

/** A message or a teammate's reply that matched a search. */
export const searchResultSchema = z.object({
  id: z.string(),
  /** "you" for your messages, "teammate" for a teammate's reply. */
  from: z.enum(["you", "teammate"]),
  chatId: z.string(),
  runId: z.string().nullable(),
  teammateId: z.string().nullable(),
  /** The part of the text around the match. */
  excerpt: z.string(),
  createdAt: isoDate,
});
export type SearchResult = z.infer<typeof searchResultSchema>;

/** An attachment being uploaded with `PUT /api/uploads/<id>`, or one that finished. */
export const uploadViewSchema = z.object({
  id: z.string(),
  status: uploadStatusSchema,
  /** Once complete: what to attach to a message. */
  attachment: attachmentSchema.nullable(),
});
export type UploadView = z.infer<typeof uploadViewSchema>;

/** A page a teammate published, as the library lists it. */
export const pageSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  /** Who published it; null once that teammate is deleted. */
  teammateId: z.string().nullable(),
  /** Where it was made: asking about it goes there. */
  chatId: z.string().nullable(),
  pinned: z.boolean(),
  versionCount: z.number().int().positive(),
  /** The latest version. */
  versionId: z.string(),
  version: z.number().int().positive(),
  size: z.number().int().nonnegative(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type PageSummary = z.infer<typeof pageSummarySchema>;

export const pageVersionViewSchema = z.object({
  id: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
  summary: z.string(),
  /** What changed, in the teammate's words. */
  note: z.string(),
  teammateId: z.string().nullable(),
  runId: z.string().nullable(),
  size: z.number().int().nonnegative(),
  /** What the check found that didn't stop it being published. */
  warnings: z.array(z.string()),
  createdAt: isoDate,
});
export type PageVersionView = z.infer<typeof pageVersionViewSchema>;

/** A page with all its versions, newest first. */
export const pageDetailSchema = pageSummarySchema.extend({
  /** The file it was published from, on the computer. */
  sourcePath: z.string().nullable(),
  versions: z.array(pageVersionViewSchema),
});
export type PageDetail = z.infer<typeof pageDetailSchema>;

/** A short-lived address to show one version, on the pages origin. */
export const pageLinkSchema = z.object({
  url: z.string(),
  expiresAt: isoDate,
});
export type PageLink = z.infer<typeof pageLinkSchema>;
