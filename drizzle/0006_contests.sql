CREATE TABLE IF NOT EXISTS contests (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL CHECK (format IN ('fully_open', 'csp', 'noi', 'acm', 'cf')),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  hidden_at INTEGER,
  hidden_by TEXT REFERENCES users(id),
  max_submissions INTEGER NOT NULL DEFAULT 0,
  freeze_minutes INTEGER NOT NULL DEFAULT 60,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS contests_created ON contests(created_at DESC, id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS contests_schedule ON contests(starts_at, ends_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS contest_problems (
  contest_id TEXT NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  problem_id TEXT NOT NULL REFERENCES problems(id),
  label TEXT NOT NULL,
  points INTEGER NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (contest_id, problem_id),
  UNIQUE (contest_id, label)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS contest_problems_problem ON contest_problems(problem_id, contest_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS contest_participants (
  contest_id TEXT NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (contest_id, user_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS contest_participants_user ON contest_participants(user_id, joined_at DESC);
