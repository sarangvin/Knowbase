-- Which words readers turned into notes, for the heatmap on the base note
-- (notes/highlight.ts). One row per reader per phrase per note.
CREATE TABLE IF NOT EXISTS "highlights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"note_path" text NOT NULL,
	"phrase" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "highlights_path_phrase_user_unique" ON "highlights" USING btree ("note_path","phrase","user_id");
--> statement-breakpoint
-- The notes made before this table existed. The event says which note was
-- highlighted and which was made; the words are read from the link between
-- them, "[[Title|words]]", or "[[Title]]" when the words were the title.
INSERT INTO "highlights" ("user_id", "note_path", "phrase", "created_at")
SELECT user_id, note_path, lower(words), created_at
FROM (
	SELECT e.user_id, e.note_path, e.created_at,
		CASE
			WHEN position('[[' || e.title || '|' IN e.body) > 0
				THEN split_part(substr(e.body, position('[[' || e.title || '|' IN e.body) + length(e.title) + 3), ']]', 1)
			WHEN position('[[' || e.title || ']]' IN e.body) > 0 THEN e.title
		END AS words
	FROM (
		SELECT u.user_id, n.path AS note_path, u.created_at,
			regexp_replace(u.metadata->>'to', '^.*/|\.md$', '', 'g') AS title,
			substr(n.content, position('## AI Notes' IN n.content)) AS body
		FROM usage_events u
		JOIN vaults v ON v.owner_user_id = u.user_id AND v.kind = 'personal'
		JOIN notes n ON n.vault_id = v.id AND n.path = u.metadata->>'from'
		WHERE u.event_type = 'note_write' AND u.metadata->>'source' = 'highlight'
			AND position('## AI Notes' IN n.content) > 0
	) e
) w
WHERE words <> ''
ON CONFLICT DO NOTHING;
