-- The clean slate: usage is counted from model logs only, threads are kept by tools revision
-- only, and nothing reads the old memory keys. The trigger kept a deleted run's legacy totals.
DROP TRIGGER "runs_keep_legacy_usage" ON "runs";--> statement-breakpoint
DROP FUNCTION runs_keep_legacy_usage();--> statement-breakpoint
DROP TABLE "legacy_deleted_run_usage" CASCADE;--> statement-breakpoint
ALTER TABLE "memory_items" DROP CONSTRAINT "memory_items_legacy_key_unique";--> statement-breakpoint
DROP INDEX "runs_legacy_usage_idx";--> statement-breakpoint
DROP INDEX "model_requests_api_started_idx";--> statement-breakpoint
CREATE INDEX "model_requests_api_started_idx" ON "model_requests" USING btree ("started_at") WHERE "model_requests"."route" = 'api';--> statement-breakpoint
ALTER TABLE "chat_lane_threads" DROP COLUMN "tools_version";--> statement-breakpoint
ALTER TABLE "teammate_threads" DROP COLUMN "tools_version";--> statement-breakpoint
ALTER TABLE "runs" DROP COLUMN "legacy_plan_input_tokens";--> statement-breakpoint
ALTER TABLE "runs" DROP COLUMN "legacy_plan_cached_input_tokens";--> statement-breakpoint
ALTER TABLE "runs" DROP COLUMN "legacy_plan_output_tokens";--> statement-breakpoint
ALTER TABLE "runs" DROP COLUMN "legacy_plan_cost_micros";--> statement-breakpoint
ALTER TABLE "runs" DROP COLUMN "legacy_api_key_input_tokens";--> statement-breakpoint
ALTER TABLE "runs" DROP COLUMN "legacy_api_key_cached_input_tokens";--> statement-breakpoint
ALTER TABLE "runs" DROP COLUMN "legacy_api_key_output_tokens";--> statement-breakpoint
ALTER TABLE "runs" DROP COLUMN "legacy_api_key_cost_micros";--> statement-breakpoint
ALTER TABLE "runs" DROP COLUMN "legacy_usage_at";--> statement-breakpoint
ALTER TABLE "memory_items" DROP COLUMN "legacy_key";--> statement-breakpoint
ALTER TABLE "model_requests" DROP COLUMN "counts_usage";--> statement-breakpoint
-- The app no longer settles main chats as it reads them: an archived chat never keeps the role,
-- and a teammate with an open direct chat has one main chat, its most recently active.
UPDATE "chats" SET "main" = false WHERE "main" AND "archived_at" IS NOT NULL;--> statement-breakpoint
UPDATE "chats" SET "main" = true WHERE "id" IN (
  SELECT DISTINCT ON (c."teammate_id") c."id"
  FROM "chats" c
  WHERE c."kind" = 'direct' AND c."archived_at" IS NULL AND c."teammate_id" IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM "chats" m
      WHERE m."teammate_id" = c."teammate_id" AND m."main" AND m."archived_at" IS NULL
    )
  ORDER BY c."teammate_id", c."last_activity_at" DESC, c."created_at" DESC
);
