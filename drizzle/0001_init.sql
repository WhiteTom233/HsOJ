CREATE TABLE IF NOT EXISTS problems (
  id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'program',
  statement TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]', samples_json TEXT NOT NULL, cases_key TEXT NOT NULL,
  limits_json TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL, created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  languages_json TEXT NOT NULL DEFAULT '["python3","cpp17"]',
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT, last_seen_at INTEGER
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, problem_id TEXT NOT NULL REFERENCES problems(id),
  language TEXT NOT NULL, source_key TEXT NOT NULL, status TEXT NOT NULL,
  idempotency_key TEXT, idempotency_payload_hash TEXT,
  verdict TEXT, score INTEGER, result_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 3,
  lease_token TEXT, lease_until INTEGER, node_id TEXT REFERENCES nodes(id),
  last_error TEXT
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS submissions_queue ON submissions(status, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS submissions_owner ON submissions(user_id, created_at DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS submissions_idempotency ON submissions(user_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
