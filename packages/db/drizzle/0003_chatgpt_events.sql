CREATE TABLE "chatgpt_event_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subscription_id" text NOT NULL,
	"notification_id" uuid NOT NULL,
	"data" jsonb NOT NULL,
	"fallback" boolean NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "chatgpt_event_deliveries_status" CHECK ("chatgpt_event_deliveries"."status" in ('pending','delivered','failed'))
);
--> statement-breakpoint
CREATE TABLE "chatgpt_event_subscriptions" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text NOT NULL,
	"event" text NOT NULL,
	"arguments" jsonb NOT NULL,
	"teammate_ids" uuid[],
	"callback_url" text NOT NULL,
	"secret_encrypted" text NOT NULL,
	"previous_secret_encrypted" text,
	"previous_secret_until" timestamp with time zone,
	"refresh_before" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_delivery_at" timestamp with time zone,
	"last_error" text,
	"failed_since" timestamp with time zone,
	CONSTRAINT "chatgpt_event_subscriptions_event" CHECK ("chatgpt_event_subscriptions"."event" in ('run_finished','run_failed','approval_requested','teammate_message','takeover_requested')),
	CONSTRAINT "chatgpt_event_subscriptions_last_error" CHECK ("chatgpt_event_subscriptions"."last_error" in ('connection_refused','timeout','tls_error','http_4xx','http_5xx','challenge_failed'))
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "approval_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "approval_kind" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "takeover_id" uuid;--> statement-breakpoint
ALTER TABLE "chatgpt_event_deliveries" ADD CONSTRAINT "chatgpt_event_deliveries_subscription_id_chatgpt_event_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."chatgpt_event_subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chatgpt_event_deliveries" ADD CONSTRAINT "chatgpt_event_deliveries_notification_id_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notifications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chatgpt_event_subscriptions" ADD CONSTRAINT "chatgpt_event_subscriptions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chatgpt_event_deliveries_due_idx" ON "chatgpt_event_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE UNIQUE INDEX "chatgpt_event_deliveries_subscription_notification_idx" ON "chatgpt_event_deliveries" USING btree ("subscription_id","notification_id");--> statement-breakpoint
CREATE INDEX "chatgpt_event_deliveries_notification_idx" ON "chatgpt_event_deliveries" USING btree ("notification_id");--> statement-breakpoint
CREATE INDEX "chatgpt_event_subscriptions_event_idx" ON "chatgpt_event_subscriptions" USING btree ("event");