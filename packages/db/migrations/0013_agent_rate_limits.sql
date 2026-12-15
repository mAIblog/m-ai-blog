ALTER TABLE `instance_settings` ADD `agent_daily_drafts` integer DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `agent_daily_reviews` integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `agent_daily_publishes` integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `agent_daily_uploads` integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `agent_daily_imports` integer DEFAULT 50 NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_policies` ADD `daily_draft_limit` integer;--> statement-breakpoint
ALTER TABLE `agent_policies` ADD `daily_review_limit` integer;--> statement-breakpoint
ALTER TABLE `agent_policies` ADD `daily_upload_limit` integer;--> statement-breakpoint
ALTER TABLE `agent_policies` ADD `daily_import_limit` integer;--> statement-breakpoint
CREATE INDEX `audit_log_actor_created_idx` ON `audit_log` (`actor_user_id`,`created_at`);