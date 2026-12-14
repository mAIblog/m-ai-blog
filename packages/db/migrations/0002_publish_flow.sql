CREATE TABLE `upload_tokens` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`asset_id` text NOT NULL,
	`blog_id` text NOT NULL,
	`mime` text NOT NULL,
	`size` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`created_by_user_id` text,
	`agent_client_id` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`blog_id`) REFERENCES `blogs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `upload_tokens_asset_idx` ON `upload_tokens` (`asset_id`);--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `publish_grace_minutes` integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE `revisions` ADD `excerpt` text;--> statement-breakpoint
ALTER TABLE `revisions` ADD `published_at` integer;