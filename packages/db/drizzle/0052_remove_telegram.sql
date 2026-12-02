DROP TABLE "telegram" CASCADE;--> statement-breakpoint
DROP TABLE "telegram_messages" CASCADE;--> statement-breakpoint
ALTER TABLE "messages" DROP COLUMN "via";--> statement-breakpoint
-- The stored bot token and the notifications only Telegram made have no reader left.
DELETE FROM "credentials" WHERE "kind" = 'telegram_bot_token';--> statement-breakpoint
DELETE FROM "notifications" WHERE "kind" = 'telegram_skipped';
