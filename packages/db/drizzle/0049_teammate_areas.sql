CREATE TABLE "areas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"emoji" text DEFAULT '' NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "teammates" ADD COLUMN "area_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "areas_name_unique" ON "areas" USING btree (lower("name"));--> statement-breakpoint
ALTER TABLE "teammates" ADD CONSTRAINT "teammates_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE set null ON UPDATE no action;