-- A phone registered by an app from before it sent its sign-in gets nothing more: it registers again when the app is opened.
DELETE FROM "native_push_devices" WHERE "registration" IS NULL OR "session_id" IS NULL;--> statement-breakpoint
ALTER TABLE "native_push_devices" ALTER COLUMN "registration" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "native_push_devices" ALTER COLUMN "session_id" SET NOT NULL;