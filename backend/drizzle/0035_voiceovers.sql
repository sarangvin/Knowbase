CREATE TABLE IF NOT EXISTS "voiceovers" (
	"path" text PRIMARY KEY NOT NULL,
	"script" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"asked" boolean NOT NULL,
	"asker" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"url" text,
	"seconds" integer,
	"bytes" integer,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ready_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "voiceovers_status_idx" ON "voiceovers" USING btree ("status","queued_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "voiceovers_asker_idx" ON "voiceovers" USING btree ("asker","queued_at");
