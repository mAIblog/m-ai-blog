ALTER TABLE `approvals` ADD `agent_client_id` text;--> statement-breakpoint
ALTER TABLE `suggestions` ADD `original_text` text;--> statement-breakpoint
ALTER TABLE `suggestions` ADD `applied_revision_id` text REFERENCES revisions(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `agent_policies` ADD `daily_limit` integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_policies` ADD `allowed_topics` text;