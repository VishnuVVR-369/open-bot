-- The table was named after the import job that first wrote it. What it holds now is what was
-- forgotten, so that it is never learned again.
ALTER TABLE "memory_imports" RENAME TO "memory_forgotten";--> statement-breakpoint
ALTER TABLE "memory_forgotten" RENAME CONSTRAINT "memory_imports_pkey" TO "memory_forgotten_pkey";--> statement-breakpoint
-- The import job's own keys (`legacy:file:<teammate id>`) have had no reader since it was removed.
DELETE FROM "memory_forgotten" WHERE "key" NOT LIKE 'forgotten:%' AND "key" NOT LIKE 'forget-source:%';
