DROP INDEX IF EXISTS problems_visibility_created;
--> statement-breakpoint
DROP INDEX IF EXISTS problems_deleted_visibility_created;
--> statement-breakpoint
ALTER TABLE problems DROP COLUMN hidden_at;
--> statement-breakpoint
ALTER TABLE problems DROP COLUMN hidden_by;
--> statement-breakpoint
CREATE INDEX problems_deleted_created_slug ON problems(deleted_at, created_at, slug);
