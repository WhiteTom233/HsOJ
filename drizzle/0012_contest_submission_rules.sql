ALTER TABLE contests
  ADD COLUMN penalty_mode TEXT NOT NULL DEFAULT 'score'
  CHECK (penalty_mode IN ('score', 'submission_lock'));
--> statement-breakpoint
ALTER TABLE contest_problems
  ADD COLUMN max_submissions INTEGER NOT NULL DEFAULT 0
  CHECK (max_submissions BETWEEN 0 AND 2147483647);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS submissions_contest_problem_gate
  ON submissions(contest_id, user_id, problem_id, created_at)
  WHERE scope = 'contest' AND batch_id IS NULL;
