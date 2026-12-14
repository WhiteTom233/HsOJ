CREATE TABLE IF NOT EXISTS contest_batches (
  id TEXT PRIMARY KEY,
  contest_id TEXT NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','finished','failed','cancelled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  error TEXT
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS contest_batches_contest_created ON contest_batches(contest_id, created_at DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS contest_batch_problems (
  batch_id TEXT NOT NULL REFERENCES contest_batches(id) ON DELETE CASCADE,
  problem_id TEXT NOT NULL REFERENCES problems(id),
  label TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  points INTEGER NOT NULL,
  position INTEGER NOT NULL,
  cases_key TEXT NOT NULL,
  limits_json TEXT NOT NULL,
  PRIMARY KEY(batch_id, problem_id),
  UNIQUE(batch_id, label)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS contest_batch_entrants (
  batch_id TEXT NOT NULL REFERENCES contest_batches(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY(batch_id, user_id),
  UNIQUE(batch_id, name)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS contest_batch_programs (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES contest_batches(id) ON DELETE CASCADE,
  entrant_id TEXT NOT NULL,
  problem_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  path TEXT NOT NULL,
  submission_id TEXT NOT NULL REFERENCES submissions(id),
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS contest_batch_programs_batch ON contest_batch_programs(batch_id, created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS contest_batch_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL REFERENCES contest_batches(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  level TEXT NOT NULL CHECK(level IN ('info','warning','error')),
  message TEXT NOT NULL,
  path TEXT
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS contest_batch_logs_batch ON contest_batch_logs(batch_id, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS submissions_batch_queue ON submissions(batch_id, status, created_at) WHERE scope='batch';
