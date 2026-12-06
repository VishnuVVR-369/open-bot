ALTER TABLE "messages" ADD COLUMN "via" text;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "decided_via" text;--> statement-breakpoint
CREATE INDEX "messages_via_idx" ON "messages" USING btree ("created_at") WHERE "messages"."via" is not null;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_via_check" CHECK ("messages"."via" in ('chatgpt'));--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_decided_via_check" CHECK ("approvals"."decided_via" in ('chatgpt'));