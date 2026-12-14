ALTER TABLE drive_shares ADD COLUMN kind TEXT NOT NULL DEFAULT 'file' CHECK(kind IN ('file','directory'));
--> statement-breakpoint
ALTER TABLE drive_shares ADD COLUMN password_hash TEXT;
--> statement-breakpoint
ALTER TABLE drive_shares ADD COLUMN password_salt TEXT;
--> statement-breakpoint
CREATE TABLE drive_share_items (id TEXT PRIMARY KEY, share_id TEXT NOT NULL REFERENCES drive_shares(id) ON DELETE CASCADE, entry_id TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('file','directory')), size INTEGER NOT NULL, object_key TEXT);
--> statement-breakpoint
CREATE UNIQUE INDEX drive_share_items_entry ON drive_share_items(share_id,entry_id);
--> statement-breakpoint
CREATE INDEX drive_share_items_lookup ON drive_share_items(entry_id,share_id);
--> statement-breakpoint
CREATE TABLE drive_share_tickets (token_hash TEXT PRIMARY KEY, share_id TEXT NOT NULL REFERENCES drive_shares(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX drive_share_tickets_expiry ON drive_share_tickets(expires_at);
--> statement-breakpoint
CREATE TABLE drive_share_attempts (token_hash TEXT NOT NULL, slot INTEGER NOT NULL, attempts INTEGER NOT NULL, window_until INTEGER NOT NULL, PRIMARY KEY(token_hash,slot));
--> statement-breakpoint
INSERT INTO drive_share_items(id,share_id,entry_id,path,kind,size,object_key)
SELECT lower(hex(randomblob(16))),s.id,e.id,s.name,'file',e.size,e.object_key
FROM drive_shares s
JOIN drive_entries e ON e.id=s.entry_id AND e.owner_id=s.owner_id AND e.object_key=s.object_key
WHERE s.kind='file' AND e.kind='file'
  AND NOT EXISTS (SELECT 1 FROM drive_share_items i WHERE i.share_id=s.id);
