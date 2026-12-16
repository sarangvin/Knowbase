CREATE TABLE IF NOT EXISTS "voice_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid REFERENCES "users"("id") ON DELETE cascade,
	"visitor" text,
	"path" text NOT NULL,
	"action" text NOT NULL,
	"seconds" integer DEFAULT 0 NOT NULL,
	"internal" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "voice_log_created_idx" ON "voice_log" USING btree ("created_at");
