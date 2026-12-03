-- The baseline: the whole schema, for an empty database. drizzle-kit generated it from
-- `packages/db/src/schema`; the statements marked "By hand" are the ones it cannot generate.
-- By hand: the `vector` type of "memory_embeddings"."embedding" comes from pgvector.
CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
-- By hand: the two functions the model logs search with. "model_blobs_search_idx" below calls
-- the first, so it has to exist before that index.
-- What text search reads of a blob: its JSON string values, decoded (so "a\nb" is two words),
-- without object keys, the values of structural fields (type, role, status, ids) or encrypted
-- reasoning. A blob jsonb can't read, or one over a million characters, is read as text with its
-- escapes undone instead, so indexing never fails a write. Either way only the first 100,000
-- characters count (`MODEL_LOG_SEARCH_CHARS` in @open-bot/domain). The index and the search must
-- call it identically. It is left parallel unsafe: its exception handler starts a subtransaction.
CREATE FUNCTION "model_blob_search_text"("content" text) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
  doc jsonb;
BEGIN
  IF length(content) <= 1000000 THEN
    BEGIN
      doc := content::jsonb;
    EXCEPTION WHEN others THEN
      doc := NULL;
    END;
  END IF;
  IF doc IS NULL THEN
    RETURN regexp_replace(
      regexp_replace(left(content, 100000), '\\(?:[nrtbf]|u[0-9a-fA-F]{4})', ' ', 'g'),
      '\\(.)', '\1', 'g');
  END IF;
  RETURN left(coalesce((
    SELECT string_agg(s, ' ') FROM (
      SELECT doc #>> '{}' AS s WHERE jsonb_typeof(doc) = 'string'
      UNION ALL
      SELECT f.value #>> '{}'
      FROM jsonb_path_query(doc, 'strict $.** ? (@.type() == "object")') AS o(obj),
        jsonb_each(o.obj) AS f
      WHERE jsonb_typeof(f.value) = 'string'
        AND f.key NOT IN ('type', 'role', 'status', 'id', 'call_id', 'encrypted_content')
      UNION ALL
      SELECT e.value #>> '{}'
      FROM jsonb_path_query(doc, 'strict $.** ? (@.type() == "array")') AS a(arr),
        jsonb_array_elements(a.arr) AS e
      WHERE jsonb_typeof(e.value) = 'string'
    ) strings
    WHERE s !~ '^gAAAA'), ''), 100000);
END
$$;--> statement-breakpoint
-- By hand: a blob's JSON as jsonb, or null when jsonb refuses it (a NUL kept as \u0000, a lone surrogate),
-- so one such blob never fails a query that reads many.
CREATE FUNCTION "model_blob_jsonb"("content" text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
BEGIN
  RETURN content::jsonb;
EXCEPTION WHEN others THEN
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "passkey" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"public_key" text NOT NULL,
	"user_id" text NOT NULL,
	"credential_id" text NOT NULL,
	"counter" integer NOT NULL,
	"device_type" text NOT NULL,
	"backed_up" boolean NOT NULL,
	"transports" text,
	"created_at" timestamp with time zone,
	"aaguid" text
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "areas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"emoji" text DEFAULT '' NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "teammate_copies" (
	"teammate_id" uuid PRIMARY KEY NOT NULL,
	"source_id" uuid NOT NULL,
	"copy_memory" boolean NOT NULL,
	"memory_copied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "teammates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"role" text NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"color" text NOT NULL,
	"emoji" text DEFAULT '' NOT NULL,
	"autonomy" text DEFAULT 'risky' NOT NULL,
	"model" text DEFAULT 'gpt-6.1-sol' NOT NULL,
	"reasoning_effort" text DEFAULT 'medium' NOT NULL,
	"is_lead" boolean DEFAULT false NOT NULL,
	"area_id" uuid,
	"monthly_budget_cents" integer,
	"auto_approve_cents" integer DEFAULT 0 NOT NULL,
	"lessons_changed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "chat_members" (
	"chat_id" uuid NOT NULL,
	"teammate_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_members_chat_id_teammate_id_pk" PRIMARY KEY("chat_id","teammate_id")
);
--> statement-breakpoint
CREATE TABLE "chats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"titled" boolean DEFAULT false NOT NULL,
	"teammate_id" uuid,
	"main" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "chats_main_direct" CHECK (not "chats"."main" or "chats"."kind" = 'direct')
);
--> statement-breakpoint
CREATE TABLE "message_dispatches" (
	"message_id" uuid NOT NULL,
	"teammate_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_dispatches_message_id_teammate_id_pk" PRIMARY KEY("message_id","teammate_id")
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chat_id" uuid NOT NULL,
	"role" text NOT NULL,
	"text" text NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mentions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"steered_run_id" uuid,
	"redo_of_run_id" uuid,
	"feedback_request" jsonb,
	"client_id" uuid,
	"dispatch_status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "teammate_threads" (
	"chat_id" uuid NOT NULL,
	"teammate_id" uuid NOT NULL,
	"lane" text NOT NULL,
	"codex_thread_id" text NOT NULL,
	"memory_generation" text DEFAULT '' NOT NULL,
	"tools_revision" text,
	"auth_mode" text DEFAULT 'plan' NOT NULL,
	"configuration_key" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teammate_threads_chat_id_teammate_id_lane_pk" PRIMARY KEY("chat_id","teammate_id","lane")
);
--> statement-breakpoint
CREATE TABLE "uploads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"path" text NOT NULL,
	"name" text NOT NULL,
	"mime" text NOT NULL,
	"size" bigint NOT NULL,
	"sha256" text NOT NULL,
	"status" text NOT NULL,
	"copied_to" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid,
	"kind" text NOT NULL,
	"mime" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "run_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"chat_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chat_id" uuid NOT NULL,
	"teammate_id" uuid NOT NULL,
	"trigger" text NOT NULL,
	"lane" text DEFAULT 'chat' NOT NULL,
	"quiet" boolean DEFAULT false NOT NULL,
	"passed_on_at" timestamp with time zone,
	"prompt" text NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"message_id" uuid,
	"schedule_id" uuid,
	"trigger_id" uuid,
	"parent_run_id" uuid,
	"task_id" uuid,
	"screen_id" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"waiting_for" text,
	"error" text,
	"auth_mode" text,
	"codex_thread_id" text,
	"codex_turn_id" text,
	"final_text" text,
	"rating" text,
	"cancel_requested_at" timestamp with time zone,
	"read_outside_data" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "page_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"page_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"teammate_id" uuid,
	"run_id" uuid,
	"title" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"html" text NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"thumbnail" "bytea",
	"thumbnail_dark" "bytea",
	"issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"teammate_id" uuid,
	"chat_id" uuid,
	"title" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"source_path" text,
	"current_version_id" uuid,
	"version_count" integer DEFAULT 0 NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approval_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"teammate_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"pattern" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"teammate_id" uuid NOT NULL,
	"chat_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"item_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "computers" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"provider" text DEFAULT 'docker' NOT NULL,
	"provider_ref" text,
	"egress_mode" text DEFAULT 'prefer' NOT NULL,
	"phone_egress" text DEFAULT 'fallback' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "screen_operations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"takeover_id" uuid,
	"screen_id" uuid,
	"status" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "screen_takeovers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"screen_id" uuid,
	"status" text NOT NULL,
	"requested_by_run_id" uuid,
	"requested_by_teammate_id" uuid,
	"reason" text,
	"item_id" text,
	"interrupted_run_id" uuid,
	"note" text,
	"end_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "takeover_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"continuation_run_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "instruction_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"teammate_id" uuid NOT NULL,
	"current" text NOT NULL,
	"proposed" text NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"run_id" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lessons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"teammate_id" uuid NOT NULL,
	"run_id" uuid,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"instructions" text NOT NULL,
	"teammate_id" uuid,
	"created_by" text NOT NULL,
	"created_by_teammate_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid,
	"account_id" uuid,
	"grant_revision" integer NOT NULL,
	"connection_revision" integer NOT NULL,
	"teammate_id" uuid,
	"run_id" uuid,
	"chat_id" uuid,
	"item_id" text NOT NULL,
	"tool" text NOT NULL,
	"effect" text NOT NULL,
	"request" jsonb NOT NULL,
	"summary" text NOT NULL,
	"labels" jsonb NOT NULL,
	"preview" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"approval_id" uuid,
	"attempt" integer DEFAULT 0 NOT NULL,
	"provider_ref" jsonb,
	"result" jsonb,
	"error" text,
	"next_check_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"reported_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"external_id" text NOT NULL,
	"oauth_client_id" uuid NOT NULL,
	"display" text NOT NULL,
	"scopes" text[] DEFAULT '{}'::text[] NOT NULL,
	"encrypted" text NOT NULL,
	"credential_version" integer DEFAULT 1 NOT NULL,
	"grant_revision" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'connected' NOT NULL,
	"last_error" text,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_refreshed_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_resources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"kind" text NOT NULL,
	"private" boolean DEFAULT false NOT NULL,
	"action_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"label" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'mcp' NOT NULL,
	"transport" text,
	"url" text,
	"command" text,
	"args" text[] DEFAULT '{}'::text[] NOT NULL,
	"encrypted" text,
	"secret_names" text[] DEFAULT '{}'::text[] NOT NULL,
	"teammate_ids" uuid[],
	"enabled" boolean DEFAULT true NOT NULL,
	"account_id" uuid,
	"capabilities" text[] DEFAULT '{}'::text[] NOT NULL,
	"ask_before_acting" boolean DEFAULT true NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connections_kind_shape" CHECK (("connections"."kind" = 'mcp' and "connections"."transport" is not null and "connections"."account_id" is null) or ("connections"."kind" <> 'mcp' and "connections"."transport" is null and "connections"."account_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "oauth_clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"source" text NOT NULL,
	"client_id" text NOT NULL,
	"encrypted_secret" text,
	"hint" text,
	"issuer" text,
	"redirect_uri" text,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_states" (
	"state" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"verifier" text NOT NULL,
	"session_id" text NOT NULL,
	"purpose" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"teammate_id" uuid NOT NULL,
	"title" text NOT NULL,
	"prompt" text NOT NULL,
	"kind" text NOT NULL,
	"cron" text,
	"run_at" timestamp with time zone,
	"timezone" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"quiet" boolean DEFAULT false NOT NULL,
	"check_in" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL,
	"created_by_run_id" uuid,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trigger_firings" (
	"trigger_id" uuid NOT NULL,
	"key" text NOT NULL,
	"run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trigger_firings_trigger_id_key_pk" PRIMARY KEY("trigger_id","key")
);
--> statement-breakpoint
CREATE TABLE "triggers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"teammate_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"prompt" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"url" text,
	"interval_minutes" integer,
	"look_for" text,
	"snapshot" text,
	"next_check_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"last_error" text,
	"token" text,
	"connection_id" uuid,
	"query" text,
	"lead_minutes" integer,
	"cursor" text,
	"last_fired_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_by_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "native_push_devices" (
	"token" text PRIMARY KEY NOT NULL,
	"platform" text NOT NULL,
	"device" text DEFAULT '' NOT NULL,
	"registration" text NOT NULL,
	"session_id" text NOT NULL,
	"last_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"teammate_id" uuid,
	"chat_id" uuid,
	"run_id" uuid,
	"page_id" uuid,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"endpoint" text PRIMARY KEY NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"device" text DEFAULT '' NOT NULL,
	"last_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "run_progress_notifications" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"shown_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "credentials" (
	"kind" text PRIMARY KEY NOT NULL,
	"encrypted" text NOT NULL,
	"hint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"monthly_cap_micros" bigint DEFAULT 20000000 NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"chatgpt_auth_source" text DEFAULT 'host' NOT NULL,
	"about_me" text DEFAULT '' NOT NULL,
	"about_me_updated_at" timestamp with time zone,
	"plan_limited_until" timestamp with time zone,
	"model_log_retention_days" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "swarm_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"swarm_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"instructions" text NOT NULL,
	"chat_id" uuid,
	"run_id" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"result" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "swarms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"teammate_id" uuid NOT NULL,
	"chat_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"item_id" text NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'todo' NOT NULL,
	"owner_teammate_id" uuid,
	"due_on" date,
	"position" double precision DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_by_teammate_id" uuid,
	"chat_id" uuid,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"teammate_id" uuid NOT NULL,
	"card_id" uuid,
	"run_id" uuid,
	"chat_id" uuid,
	"approval_id" uuid,
	"amount_cents" integer NOT NULL,
	"merchant" text NOT NULL,
	"description" text NOT NULL,
	"status" text NOT NULL,
	"note" text,
	"fillable_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vault_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"domain" text,
	"hint" text NOT NULL,
	"encrypted" text NOT NULL,
	"teammate_ids" uuid[],
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "egress_devices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"secret_hash" text NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"push_token" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "email_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"domain" text,
	"inbound_token" text NOT NULL,
	"api_base_url" text DEFAULT 'https://api.postmarkapp.com' NOT NULL,
	"last_received_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"teammate_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"reply_to_id" uuid,
	"approval_id" uuid,
	"chat_id" uuid,
	"item_id" text,
	"error" text,
	"message_id" text,
	"in_reply_to" text,
	"from" text NOT NULL,
	"to" text NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_contexts" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"teammate_id" uuid NOT NULL,
	"generation" text NOT NULL,
	"refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_embeddings" (
	"memory_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"model" text NOT NULL,
	"embedding" vector NOT NULL,
	CONSTRAINT "memory_embeddings_memory_id_model_pk" PRIMARY KEY("memory_id","model")
);
--> statement-breakpoint
CREATE TABLE "memory_forgotten" (
	"key" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_generations" (
	"scope" text PRIMARY KEY NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"teammate_id" uuid,
	"kind" text DEFAULT 'fact' NOT NULL,
	"content" text NOT NULL,
	"key" text,
	"fingerprint" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone,
	"source" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_kind_check" CHECK ("memory_items"."kind" in ('fact','preference','lesson','note')),
	CONSTRAINT "memory_state_check" CHECK ("memory_items"."state" in ('active','candidate','deleted')),
	CONSTRAINT "memory_revision_positive" CHECK ("memory_items"."revision" > 0),
	CONSTRAINT "memory_deleted_empty" CHECK ("memory_items"."state" <> 'deleted' or "memory_items"."content" = '')
);
--> statement-breakpoint
CREATE TABLE "memory_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"memory_id" uuid,
	"revision" integer,
	"run_id" uuid,
	"dedupe_key" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_until" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_jobs_dedupe_key_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "memory_job_kind_check" CHECK ("memory_jobs"."kind" in ('embed','extract'))
);
--> statement-breakpoint
CREATE TABLE "memory_revisions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"memory_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"content" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"source" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_usage" (
	"day" date PRIMARY KEY NOT NULL,
	"requests" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "codex_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid,
	"codex_thread_id" text,
	"codex_turn_id" text,
	"item_id" text,
	"sequence" bigint NOT NULL,
	"direction" text NOT NULL,
	"kind" text NOT NULL,
	"method" text NOT NULL,
	"rpc_id" text,
	"payload" jsonb,
	"delta_counts" jsonb,
	"at" timestamp with time zone NOT NULL,
	"bodies_expired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "codex_events_direction_check" CHECK ("codex_events"."direction" in ('to_codex','from_codex')),
	CONSTRAINT "codex_events_kind_check" CHECK ("codex_events"."kind" in ('request','response','notification'))
);
--> statement-breakpoint
CREATE TABLE "model_blobs" (
	"hash" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"content" text NOT NULL,
	"bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_blobs_kind_check" CHECK ("model_blobs"."kind" in ('item','instructions','tools'))
);
--> statement-breakpoint
CREATE TABLE "model_log_gaps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"first_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	"requests" integer NOT NULL,
	"codex_events" integer DEFAULT 0 NOT NULL,
	"run_turns" integer DEFAULT 0 NOT NULL,
	"api_requests" integer DEFAULT 0 NOT NULL,
	"api_cost_micros" bigint DEFAULT 0 NOT NULL,
	"api_requests_estimated" integer DEFAULT 0 NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_request_items" (
	"request_id" uuid NOT NULL,
	"side" text NOT NULL,
	"position" integer NOT NULL,
	"blob_hash" text NOT NULL,
	CONSTRAINT "model_request_items_request_id_side_position_pk" PRIMARY KEY("request_id","side","position"),
	CONSTRAINT "model_request_items_side_check" CHECK ("model_request_items"."side" in ('input','output'))
);
--> statement-breakpoint
CREATE TABLE "model_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"route" text,
	"transport" text NOT NULL,
	"method" text NOT NULL,
	"endpoint" text NOT NULL,
	"codex_thread_id" text,
	"codex_turn_id" text,
	"request_kind" text,
	"teammate_id" uuid,
	"model" text,
	"response_id" text,
	"status" integer,
	"started_at" timestamp with time zone NOT NULL,
	"first_byte_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"input_tokens" bigint,
	"cached_input_tokens" bigint,
	"output_tokens" bigint,
	"reasoning_tokens" bigint,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"usage_estimated" boolean DEFAULT false NOT NULL,
	"stop_reason" text,
	"error_type" text,
	"error_message" text,
	"request_headers" jsonb NOT NULL,
	"response_headers" jsonb,
	"rate_limit_headers" jsonb,
	"params" jsonb,
	"sent_input_from" integer,
	"instructions_hash" text,
	"tools_hash" text,
	"response_text" text,
	"reasoning_summary" text,
	"raw_response" text,
	"request_bytes" bigint DEFAULT 0 NOT NULL,
	"response_bytes" bigint DEFAULT 0 NOT NULL,
	"parse_warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"bodies_expired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_requests_source_check" CHECK ("model_requests"."source" in ('codex','memory')),
	CONSTRAINT "model_requests_route_check" CHECK ("model_requests"."route" in ('plan','api')),
	CONSTRAINT "model_requests_transport_check" CHECK ("model_requests"."transport" in ('http','websocket'))
);
--> statement-breakpoint
CREATE TABLE "model_tool_calls" (
	"request_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"call_id" text,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"namespace" text,
	"arguments" text,
	CONSTRAINT "model_tool_calls_request_id_position_pk" PRIMARY KEY("request_id","position")
);
--> statement-breakpoint
CREATE TABLE "run_turns" (
	"codex_thread_id" text NOT NULL,
	"codex_turn_id" text NOT NULL,
	"run_id" uuid NOT NULL,
	"access_mode" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "run_turns_codex_thread_id_codex_turn_id_pk" PRIMARY KEY("codex_thread_id","codex_turn_id"),
	CONSTRAINT "run_turns_access_mode_check" CHECK ("run_turns"."access_mode" in ('plan','api_key'))
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passkey" ADD CONSTRAINT "passkey_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teammate_copies" ADD CONSTRAINT "teammate_copies_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teammate_copies" ADD CONSTRAINT "teammate_copies_source_id_teammates_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teammates" ADD CONSTRAINT "teammates_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_members" ADD CONSTRAINT "chat_members_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_members" ADD CONSTRAINT "chat_members_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chats" ADD CONSTRAINT "chats_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_dispatches" ADD CONSTRAINT "message_dispatches_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_dispatches" ADD CONSTRAINT "message_dispatches_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teammate_threads" ADD CONSTRAINT "teammate_threads_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teammate_threads" ADD CONSTRAINT "teammate_threads_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_events" ADD CONSTRAINT "run_events_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_events" ADD CONSTRAINT "run_events_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_versions" ADD CONSTRAINT "page_versions_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_versions" ADD CONSTRAINT "page_versions_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_versions" ADD CONSTRAINT "page_versions_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_rules" ADD CONSTRAINT "approval_rules_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screen_operations" ADD CONSTRAINT "screen_operations_takeover_id_screen_takeovers_id_fk" FOREIGN KEY ("takeover_id") REFERENCES "public"."screen_takeovers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screen_operations" ADD CONSTRAINT "screen_operations_screen_id_teammates_id_fk" FOREIGN KEY ("screen_id") REFERENCES "public"."teammates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screen_takeovers" ADD CONSTRAINT "screen_takeovers_screen_id_teammates_id_fk" FOREIGN KEY ("screen_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screen_takeovers" ADD CONSTRAINT "screen_takeovers_requested_by_run_id_runs_id_fk" FOREIGN KEY ("requested_by_run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screen_takeovers" ADD CONSTRAINT "screen_takeovers_requested_by_teammate_id_teammates_id_fk" FOREIGN KEY ("requested_by_teammate_id") REFERENCES "public"."teammates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screen_takeovers" ADD CONSTRAINT "screen_takeovers_interrupted_run_id_runs_id_fk" FOREIGN KEY ("interrupted_run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeover_deliveries" ADD CONSTRAINT "takeover_deliveries_id_screen_takeovers_id_fk" FOREIGN KEY ("id") REFERENCES "public"."screen_takeovers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instruction_proposals" ADD CONSTRAINT "instruction_proposals_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instruction_proposals" ADD CONSTRAINT "instruction_proposals_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lessons" ADD CONSTRAINT "lessons_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lessons" ADD CONSTRAINT "lessons_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_created_by_teammate_id_teammates_id_fk" FOREIGN KEY ("created_by_teammate_id") REFERENCES "public"."teammates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_actions" ADD CONSTRAINT "account_actions_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_actions" ADD CONSTRAINT "account_actions_account_id_account_connections_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_actions" ADD CONSTRAINT "account_actions_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_actions" ADD CONSTRAINT "account_actions_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_actions" ADD CONSTRAINT "account_actions_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_connections" ADD CONSTRAINT "account_connections_oauth_client_id_oauth_clients_id_fk" FOREIGN KEY ("oauth_client_id") REFERENCES "public"."oauth_clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_resources" ADD CONSTRAINT "account_resources_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_resources" ADD CONSTRAINT "account_resources_action_id_account_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."account_actions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_account_id_account_connections_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account_connections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trigger_firings" ADD CONSTRAINT "trigger_firings_trigger_id_triggers_id_fk" FOREIGN KEY ("trigger_id") REFERENCES "public"."triggers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triggers" ADD CONSTRAINT "triggers_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triggers" ADD CONSTRAINT "triggers_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "native_push_devices" ADD CONSTRAINT "native_push_devices_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_progress_notifications" ADD CONSTRAINT "run_progress_notifications_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swarm_tasks" ADD CONSTRAINT "swarm_tasks_swarm_id_swarms_id_fk" FOREIGN KEY ("swarm_id") REFERENCES "public"."swarms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swarm_tasks" ADD CONSTRAINT "swarm_tasks_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swarm_tasks" ADD CONSTRAINT "swarm_tasks_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swarms" ADD CONSTRAINT "swarms_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swarms" ADD CONSTRAINT "swarms_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swarms" ADD CONSTRAINT "swarms_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_owner_teammate_id_teammates_id_fk" FOREIGN KEY ("owner_teammate_id") REFERENCES "public"."teammates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_created_by_teammate_id_teammates_id_fk" FOREIGN KEY ("created_by_teammate_id") REFERENCES "public"."teammates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_card_id_vault_items_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."vault_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emails" ADD CONSTRAINT "emails_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emails" ADD CONSTRAINT "emails_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emails" ADD CONSTRAINT "emails_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_contexts" ADD CONSTRAINT "memory_contexts_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_contexts" ADD CONSTRAINT "memory_contexts_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_embeddings" ADD CONSTRAINT "memory_embeddings_memory_id_memory_items_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memory_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_items" ADD CONSTRAINT "memory_items_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_jobs" ADD CONSTRAINT "memory_jobs_memory_id_memory_items_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memory_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_jobs" ADD CONSTRAINT "memory_jobs_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_revisions" ADD CONSTRAINT "memory_revisions_memory_id_memory_items_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memory_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "codex_events" ADD CONSTRAINT "codex_events_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_request_items" ADD CONSTRAINT "model_request_items_request_id_model_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."model_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_request_items" ADD CONSTRAINT "model_request_items_blob_hash_model_blobs_hash_fk" FOREIGN KEY ("blob_hash") REFERENCES "public"."model_blobs"("hash") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_requests" ADD CONSTRAINT "model_requests_teammate_id_teammates_id_fk" FOREIGN KEY ("teammate_id") REFERENCES "public"."teammates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_requests" ADD CONSTRAINT "model_requests_instructions_hash_model_blobs_hash_fk" FOREIGN KEY ("instructions_hash") REFERENCES "public"."model_blobs"("hash") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_requests" ADD CONSTRAINT "model_requests_tools_hash_model_blobs_hash_fk" FOREIGN KEY ("tools_hash") REFERENCES "public"."model_blobs"("hash") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_tool_calls" ADD CONSTRAINT "model_tool_calls_request_id_model_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."model_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_turns" ADD CONSTRAINT "run_turns_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "areas_name_unique" ON "areas" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "teammates_slug_unique" ON "teammates" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "chats_teammate_idx" ON "chats" USING btree ("teammate_id");--> statement-breakpoint
CREATE INDEX "chats_activity_idx" ON "chats" USING btree ("last_activity_at");--> statement-breakpoint
CREATE UNIQUE INDEX "chats_main_unique" ON "chats" USING btree ("teammate_id") WHERE "chats"."main";--> statement-breakpoint
CREATE INDEX "messages_chat_idx" ON "messages" USING btree ("chat_id","created_at");--> statement-breakpoint
CREATE INDEX "messages_attachments_idx" ON "messages" USING gin ("attachments" jsonb_path_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "messages_client_id_unique" ON "messages" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "messages_pending_dispatch_idx" ON "messages" USING btree ("created_at") WHERE "messages"."dispatch_status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "uploads_path_unique" ON "uploads" USING btree ("path");--> statement-breakpoint
CREATE INDEX "uploads_status_idx" ON "uploads" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "artifacts_run_idx" ON "artifacts" USING btree ("run_id","created_at");--> statement-breakpoint
CREATE INDEX "run_events_chat_idx" ON "run_events" USING btree ("chat_id","id");--> statement-breakpoint
CREATE INDEX "run_events_run_idx" ON "run_events" USING btree ("run_id","id");--> statement-breakpoint
CREATE INDEX "runs_chat_idx" ON "runs" USING btree ("chat_id","created_at");--> statement-breakpoint
CREATE INDEX "runs_status_idx" ON "runs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "runs_created_idx" ON "runs" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "runs_teammate_idx" ON "runs" USING btree ("teammate_id","created_at");--> statement-breakpoint
CREATE INDEX "runs_trigger_idx" ON "runs" USING btree ("trigger_id","created_at");--> statement-breakpoint
CREATE INDEX "runs_attachments_idx" ON "runs" USING gin ("attachments" jsonb_path_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "runs_user_message_unique" ON "runs" USING btree ("message_id","teammate_id") WHERE "runs"."trigger" = 'user' and "runs"."message_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "page_versions_number_unique" ON "page_versions" USING btree ("page_id","number");--> statement-breakpoint
CREATE INDEX "pages_updated_idx" ON "pages" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "pages_source_idx" ON "pages" USING btree ("teammate_id","source_path");--> statement-breakpoint
CREATE UNIQUE INDEX "approval_rules_unique" ON "approval_rules" USING btree ("teammate_id","kind","pattern");--> statement-breakpoint
CREATE INDEX "approvals_status_idx" ON "approvals" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "screen_operations_status_idx" ON "screen_operations" USING btree ("status");--> statement-breakpoint
CREATE INDEX "takeovers_status_idx" ON "screen_takeovers" USING btree ("status","screen_id");--> statement-breakpoint
CREATE INDEX "instruction_proposals_teammate_idx" ON "instruction_proposals" USING btree ("teammate_id","status");--> statement-breakpoint
CREATE INDEX "lessons_teammate_idx" ON "lessons" USING btree ("teammate_id","created_at");--> statement-breakpoint
CREATE INDEX "lessons_run_idx" ON "lessons" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skills_shared_name_unique" ON "skills" USING btree ("name") WHERE "skills"."teammate_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "skills_teammate_name_unique" ON "skills" USING btree ("teammate_id","name") WHERE "skills"."teammate_id" is not null;--> statement-breakpoint
CREATE INDEX "account_actions_status_idx" ON "account_actions" USING btree ("status","next_check_at");--> statement-breakpoint
CREATE INDEX "account_actions_unreported_idx" ON "account_actions" USING btree ("finished_at") WHERE "account_actions"."reported_at" is null and "account_actions"."finished_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "account_actions_approval_unique" ON "account_actions" USING btree ("approval_id");--> statement-breakpoint
CREATE INDEX "account_actions_connection_idx" ON "account_actions" USING btree ("connection_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "account_connections_identity_unique" ON "account_connections" USING btree ("provider","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_resources_unique" ON "account_resources" USING btree ("connection_id","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "connections_name_unique" ON "connections" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "connections_account_kind_unique" ON "connections" USING btree ("account_id","kind") WHERE "connections"."account_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_clients_identity_unique" ON "oauth_clients" USING btree ("provider","client_id");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_clients_current_unique" ON "oauth_clients" USING btree ("provider") WHERE "oauth_clients"."retired_at" is null;--> statement-breakpoint
CREATE INDEX "oauth_states_expires_idx" ON "oauth_states" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "schedules_due_idx" ON "schedules" USING btree ("enabled","next_run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "schedules_check_in_idx" ON "schedules" USING btree ("teammate_id") WHERE "schedules"."check_in";--> statement-breakpoint
CREATE INDEX "trigger_firings_created_idx" ON "trigger_firings" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "triggers_token_unique" ON "triggers" USING btree ("token");--> statement-breakpoint
CREATE INDEX "triggers_due_idx" ON "triggers" USING btree ("enabled","next_check_at");--> statement-breakpoint
CREATE INDEX "notifications_created_idx" ON "notifications" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "swarm_tasks_swarm_idx" ON "swarm_tasks" USING btree ("swarm_id","position");--> statement-breakpoint
CREATE INDEX "swarms_teammate_idx" ON "swarms" USING btree ("teammate_id","created_at");--> statement-breakpoint
CREATE INDEX "tasks_status_idx" ON "tasks" USING btree ("status","position");--> statement-breakpoint
CREATE INDEX "tasks_owner_idx" ON "tasks" USING btree ("owner_teammate_id");--> statement-breakpoint
CREATE INDEX "purchases_teammate_idx" ON "purchases" USING btree ("teammate_id","created_at");--> statement-breakpoint
CREATE INDEX "emails_teammate_idx" ON "emails" USING btree ("teammate_id","created_at");--> statement-breakpoint
CREATE INDEX "memory_items_scope_state" ON "memory_items" USING btree ("teammate_id","state");--> statement-breakpoint
CREATE INDEX "memory_items_search" ON "memory_items" USING gin (to_tsvector('english', "content" || ' ' || regexp_replace(coalesce("key", ''),'[^[:alnum:]]+',' ','g')));--> statement-breakpoint
CREATE UNIQUE INDEX "memory_items_live_fingerprint" ON "memory_items" USING btree (coalesce("teammate_id"::text, 'shared'),"fingerprint") WHERE "memory_items"."state" <> 'deleted';--> statement-breakpoint
CREATE UNIQUE INDEX "memory_items_live_topic" ON "memory_items" USING btree (coalesce("teammate_id"::text, 'shared'),"key") WHERE "memory_items"."state" = 'active' and "memory_items"."key" is not null;--> statement-breakpoint
CREATE INDEX "memory_jobs_pending" ON "memory_jobs" USING btree ("available_at") WHERE "memory_jobs"."completed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "memory_revisions_version" ON "memory_revisions" USING btree ("memory_id","revision");--> statement-breakpoint
CREATE INDEX "codex_events_run_idx" ON "codex_events" USING btree ("run_id","sequence");--> statement-breakpoint
CREATE INDEX "codex_events_completed_idx" ON "codex_events" USING btree ("at") WHERE "codex_events"."method" = 'item/completed';--> statement-breakpoint
CREATE INDEX "codex_events_unexpired_idx" ON "codex_events" USING btree ("at") WHERE "codex_events"."bodies_expired_at" is null;--> statement-breakpoint
CREATE INDEX "codex_events_item_idx" ON "codex_events" USING btree ("codex_thread_id","item_id");--> statement-breakpoint
CREATE INDEX "codex_events_turn_idx" ON "codex_events" USING btree ("codex_thread_id","codex_turn_id");--> statement-breakpoint
CREATE INDEX "model_blobs_search_idx" ON "model_blobs" USING gin (to_tsvector('simple', model_blob_search_text("content")));--> statement-breakpoint
CREATE INDEX "model_request_items_blob_idx" ON "model_request_items" USING btree ("blob_hash");--> statement-breakpoint
CREATE INDEX "model_requests_turn_idx" ON "model_requests" USING btree ("codex_thread_id","codex_turn_id");--> statement-breakpoint
CREATE INDEX "model_requests_started_idx" ON "model_requests" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "model_requests_teammate_idx" ON "model_requests" USING btree ("teammate_id","started_at");--> statement-breakpoint
CREATE INDEX "model_requests_api_started_idx" ON "model_requests" USING btree ("started_at") WHERE "model_requests"."route" = 'api';--> statement-breakpoint
CREATE INDEX "model_requests_model_idx" ON "model_requests" USING btree ("model","started_at");--> statement-breakpoint
CREATE INDEX "model_requests_instructions_idx" ON "model_requests" USING btree ("instructions_hash");--> statement-breakpoint
CREATE INDEX "model_requests_tools_idx" ON "model_requests" USING btree ("tools_hash");--> statement-breakpoint
CREATE INDEX "model_requests_unexpired_idx" ON "model_requests" USING btree ("started_at") WHERE "model_requests"."bodies_expired_at" is null;--> statement-breakpoint
CREATE INDEX "model_requests_response_search_idx" ON "model_requests" USING gin (to_tsvector('simple', left(coalesce("response_text", ''), 100000)));--> statement-breakpoint
CREATE INDEX "model_tool_calls_call_idx" ON "model_tool_calls" USING btree ("call_id");--> statement-breakpoint
CREATE INDEX "model_tool_calls_name_idx" ON "model_tool_calls" USING btree ("name");--> statement-breakpoint
CREATE INDEX "run_turns_run_idx" ON "run_turns" USING btree ("run_id","started_at");--> statement-breakpoint
CREATE INDEX "run_turns_thread_started_idx" ON "run_turns" USING btree ("codex_thread_id","started_at","codex_turn_id");--> statement-breakpoint
-- By hand: blobs are mostly long JSON text read whole, and lz4 compresses them faster than the
-- default pglz. A server built without lz4 refuses it, and keeps the default instead of failing
-- the migration.
DO $$
BEGIN
	ALTER TABLE "model_blobs" ALTER COLUMN "content" SET COMPRESSION lz4;
EXCEPTION WHEN feature_not_supported OR invalid_parameter_value THEN
	RAISE NOTICE 'lz4 is not available, model_blobs.content keeps the default compression';
END $$;--> statement-breakpoint
-- By hand: payloads are JSON read whole, like blobs: lz4 where the server has it, the default
-- otherwise.
DO $$
BEGIN
	ALTER TABLE "codex_events" ALTER COLUMN "payload" SET COMPRESSION lz4;
EXCEPTION WHEN feature_not_supported OR invalid_parameter_value THEN
	RAISE NOTICE 'lz4 is not available, codex_events.payload keeps the default compression';
END $$;
