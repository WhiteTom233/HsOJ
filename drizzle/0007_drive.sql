CREATE TABLE drive_entries (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  parent_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'directory')),
  size INTEGER NOT NULL DEFAULT 0 CHECK (size >= 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at INTEGER NOT NULL,
  object_key TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX drive_entries_sibling_name ON drive_entries(owner_id,parent_id,name COLLATE NOCASE);
