ALTER TABLE submissions ADD COLUMN standard TEXT NOT NULL DEFAULT 'c++17';
--> statement-breakpoint
ALTER TABLE submissions ADD COLUMN optimization TEXT NOT NULL DEFAULT '-O2';
--> statement-breakpoint
ALTER TABLE submissions ADD COLUMN scope TEXT NOT NULL DEFAULT 'legacy';
--> statement-breakpoint
ALTER TABLE submissions ADD COLUMN contest_id TEXT;
--> statement-breakpoint
ALTER TABLE submissions ADD COLUMN batch_id TEXT;
--> statement-breakpoint
ALTER TABLE submissions ADD COLUMN cases_key TEXT;
--> statement-breakpoint
ALTER TABLE submissions ADD COLUMN limits_json TEXT NOT NULL DEFAULT '{}';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS submissions_scope_created ON submissions(scope, created_at DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS submissions_contest_created ON submissions(contest_id, created_at DESC);
