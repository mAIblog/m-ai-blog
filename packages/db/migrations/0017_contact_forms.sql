CREATE TABLE `blog_contact_forms` (
	`blog_id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`recipient_user_ids` text,
	`webhook_url` text,
	`webhook_format` text DEFAULT 'generic' NOT NULL,
	`webhook_secret` text,
	`webhook_set_by_user_id` text,
	`updated_by_user_id` text,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`blog_id`) REFERENCES `blogs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`webhook_set_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`updated_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `contact_daily_counts` (
	`form_key` text PRIMARY KEY NOT NULL,
	`day` text NOT NULL,
	`count` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `contact_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `contact_recipient_user_ids` text;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `contact_webhook_url` text;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `contact_webhook_format` text DEFAULT 'generic' NOT NULL;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `contact_webhook_secret` text;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `contact_webhook_set_by_user_id` text;