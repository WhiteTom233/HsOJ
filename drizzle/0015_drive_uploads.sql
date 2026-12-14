CREATE TABLE drive_uploads (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  parent_id TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  hashes TEXT NOT NULL,
  r2_upload_id TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','completing','completed','cancelled')),
  lease_until INTEGER NOT NULL DEFAULT 0,
  entry_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX drive_uploads_owner_parent_state ON drive_uploads(owner_id,parent_id,state,expires_at);
--> statement-breakpoint
CREATE TABLE drive_upload_parts (
  upload_id TEXT NOT NULL REFERENCES drive_uploads(id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL,
  etag TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(upload_id,part_number)
);
--> statement-breakpoint
CREATE UNIQUE INDEX drive_uploads_resume_key ON drive_uploads(owner_id,parent_id,name COLLATE NOCASE,size,hashes) WHERE state IN ('open','completing');
