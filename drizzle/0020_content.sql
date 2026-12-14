ALTER TABLE problems ADD COLUMN deleted_at INTEGER;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS problems_deleted_visibility_created ON problems(deleted_at, hidden_at, created_at, slug);
