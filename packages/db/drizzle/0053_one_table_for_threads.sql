-- One table for every Codex thread: the conversation's thread is lane 'chat', and the automation
-- and email threads of `chat_lane_threads` move in beside it under their own lane. The default
-- only fills the rows already there; every writer names the lane, so it is dropped again.
ALTER TABLE "teammate_threads" ADD COLUMN "lane" text DEFAULT 'chat' NOT NULL;--> statement-breakpoint
ALTER TABLE "teammate_threads" ALTER COLUMN "lane" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "teammate_threads" DROP CONSTRAINT "teammate_threads_chat_id_teammate_id_pk";--> statement-breakpoint
ALTER TABLE "teammate_threads" ADD CONSTRAINT "teammate_threads_chat_id_teammate_id_lane_pk" PRIMARY KEY("chat_id","teammate_id","lane");--> statement-breakpoint
INSERT INTO "teammate_threads" ("chat_id", "teammate_id", "lane", "codex_thread_id", "memory_generation", "tools_revision", "auth_mode", "configuration_key", "profile_seen_at", "lessons_seen_at", "created_at")
SELECT "chat_id", "teammate_id", "lane", "codex_thread_id", "memory_generation", "tools_revision", "auth_mode", "configuration_key", "profile_seen_at", "lessons_seen_at", "created_at"
FROM "chat_lane_threads";--> statement-breakpoint
DROP TABLE "chat_lane_threads" CASCADE;
