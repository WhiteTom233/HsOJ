CREATE TABLE IF NOT EXISTS community_posts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('discussion','blog')),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  author_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  hidden_at INTEGER,
  hidden_by TEXT,
  deleted_at INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS community_posts_public ON community_posts(kind, deleted_at, hidden_at, created_at DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS community_posts_author ON community_posts(author_id, created_at DESC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS community_replies (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  author_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  hidden_at INTEGER,
  hidden_by TEXT,
  deleted_at INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS community_replies_public ON community_replies(post_id, deleted_at, hidden_at, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS community_replies_author ON community_replies(author_id, created_at DESC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS personal_pastes (
  uuid TEXT PRIMARY KEY,
  author_id TEXT NOT NULL UNIQUE,
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
