ALTER TABLE "voiceovers" ADD COLUMN IF NOT EXISTS "take" text;--> statement-breakpoint
ALTER TABLE "voiceovers" ADD COLUMN IF NOT EXISTS "old_url" text;--> statement-breakpoint
ALTER TABLE "voiceovers" ADD COLUMN IF NOT EXISTS "claim" uuid;--> statement-breakpoint
ALTER TABLE "voiceovers" ADD COLUMN IF NOT EXISTS "worker" text;--> statement-breakpoint
ALTER TABLE "voiceovers" ADD COLUMN IF NOT EXISTS "claimed_until" timestamp with time zone;--> statement-breakpoint
UPDATE "voiceovers" SET "take" = 'good', "attempts" = 0 WHERE "status" = 'ready' AND "take" IS NULL;
