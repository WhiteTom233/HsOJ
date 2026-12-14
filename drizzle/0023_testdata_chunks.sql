CREATE TABLE IF NOT EXISTS testdata_parts (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  problem_id TEXT REFERENCES problems(id) ON DELETE CASCADE,
  bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 4194304),
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS testdata_parts_owner_created ON testdata_parts(owner_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS testdata_parts_problem ON testdata_parts(problem_id);
