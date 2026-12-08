CREATE TABLE IF NOT EXISTS "anon_tries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visitor" text NOT NULL,
	"topic_key" text NOT NULL,
	"topic" text NOT NULL,
	"space" text,
	"status" text DEFAULT 'running' NOT NULL,
	"titles" jsonb,
	"model_calls" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "anon_tries_created_idx" ON "anon_tries" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "anon_tries_visitor_idx" ON "anon_tries" USING btree ("visitor","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "anon_tries_topic_idx" ON "anon_tries" USING btree ("topic_key");
