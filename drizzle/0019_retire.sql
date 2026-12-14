DROP INDEX IF EXISTS submissions_contest_problem_gate;
--> statement-breakpoint
DROP INDEX IF EXISTS submissions_contest_created;
--> statement-breakpoint
ALTER TABLE submissions DROP COLUMN contest_id;
--> statement-breakpoint
DROP TABLE IF EXISTS contest_batch_programs;
--> statement-breakpoint
DROP TABLE IF EXISTS contest_batch_logs;
--> statement-breakpoint
DROP TABLE IF EXISTS contest_batch_entrants;
--> statement-breakpoint
DROP TABLE IF EXISTS contest_batch_problems;
--> statement-breakpoint
DROP TABLE IF EXISTS contest_invitations;
--> statement-breakpoint
DROP TABLE IF EXISTS contest_attachments;
--> statement-breakpoint
DROP TABLE IF EXISTS contest_batches;
--> statement-breakpoint
DROP TABLE IF EXISTS contest_participants;
--> statement-breakpoint
DROP TABLE IF EXISTS contest_problems;
--> statement-breakpoint
DROP TABLE IF EXISTS contests;
--> statement-breakpoint
DROP TABLE IF EXISTS drive_share_items;
--> statement-breakpoint
DROP TABLE IF EXISTS drive_share_tickets;
--> statement-breakpoint
DROP TABLE IF EXISTS drive_share_attempts;
--> statement-breakpoint
DROP TABLE IF EXISTS drive_shares;
--> statement-breakpoint
DROP TABLE IF EXISTS drive_upload_parts;
--> statement-breakpoint
DROP TABLE IF EXISTS drive_uploads;
--> statement-breakpoint
DROP TABLE IF EXISTS drive_entries;
--> statement-breakpoint
DROP TABLE IF EXISTS personal_pastes;
--> statement-breakpoint
DROP TABLE IF EXISTS access_defaults;
--> statement-breakpoint
DROP INDEX IF EXISTS users_single_owner;
--> statement-breakpoint
ALTER TABLE users DROP COLUMN role;
--> statement-breakpoint
ALTER TABLE users DROP COLUMN overrides;
--> statement-breakpoint
ALTER TABLE users DROP COLUMN muted_until;
