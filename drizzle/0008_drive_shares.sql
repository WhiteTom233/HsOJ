CREATE TABLE IF NOT EXISTS drive_shares (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  entry_revision INTEGER NOT NULL,
  name TEXT NOT NULL,
  object_key TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS drive_shares_owner_active ON drive_shares(owner_id, revoked_at, expires_at, created_at DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS drive_shares_entry_active ON drive_shares(entry_id, revoked_at, expires_at);
