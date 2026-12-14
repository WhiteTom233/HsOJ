ALTER TABLE batches ADD COLUMN uploading INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE batches ADD COLUMN entrant_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE batches ADD COLUMN test_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE batch_entrants ADD COLUMN name_key TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX batch_entrants_name_key ON batch_entrants(batch_id,name_key);
--> statement-breakpoint
ALTER TABLE batch_programs ADD COLUMN path_key TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX batch_programs_path_key ON batch_programs(batch_id,path_key);
