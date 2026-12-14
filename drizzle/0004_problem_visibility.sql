ALTER TABLE problems ADD COLUMN hidden_at INTEGER;
--> statement-breakpoint
ALTER TABLE problems ADD COLUMN hidden_by TEXT;
--> statement-breakpoint
ALTER TABLE problems ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS problems_visibility_created ON problems(hidden_at, created_at, slug);
