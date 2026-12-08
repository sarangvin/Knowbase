ALTER TABLE "anon_tries" ADD COLUMN IF NOT EXISTS "ready_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "anon_tries" ADD COLUMN IF NOT EXISTS "error" text;
