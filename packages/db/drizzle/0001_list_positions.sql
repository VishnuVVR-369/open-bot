ALTER TABLE "teammates" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- By hand: each list keeps the order it showed in, the lead first, then the oldest teammate.
UPDATE "teammates" SET "position" = ordered."position" FROM (
  SELECT "id", (row_number() OVER (PARTITION BY "area_id" ORDER BY "is_lead" DESC, "created_at", "id") - 1)::integer AS "position"
  FROM "teammates"
) AS ordered WHERE ordered."id" = "teammates"."id";--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN "position" integer;--> statement-breakpoint
-- By hand: group chats keep the order they showed in, the most recently active first.
UPDATE "chats" SET "position" = ordered."position" FROM (
  SELECT "id", (row_number() OVER (ORDER BY "last_activity_at" DESC, "id") - 1)::integer AS "position"
  FROM "chats" WHERE "kind" = 'group'
) AS ordered WHERE ordered."id" = "chats"."id";--> statement-breakpoint
ALTER TABLE "chats" ADD CONSTRAINT "chats_position_group" CHECK (("chats"."kind" = 'group') = ("chats"."position" is not null));
