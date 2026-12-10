CREATE TABLE IF NOT EXISTS "image_searches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid REFERENCES "users"("id") ON DELETE cascade,
	"visitor" text,
	"path" text NOT NULL,
	"free" boolean NOT NULL,
	"outcome" text DEFAULT 'running' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "image_searches_user_idx" ON "image_searches" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "image_searches_visitor_idx" ON "image_searches" USING btree ("visitor","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "image_searches_created_idx" ON "image_searches" USING btree ("created_at");
