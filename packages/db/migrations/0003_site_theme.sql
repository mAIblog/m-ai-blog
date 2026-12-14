CREATE TABLE `site_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`theme_id` text,
	`path` text,
	`r2_key` text NOT NULL,
	`mime` text NOT NULL,
	`size` integer NOT NULL,
	`uploaded_by_user_id` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`theme_id`) REFERENCES `themes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`uploaded_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `site_assets_r2Key_unique` ON `site_assets` (`r2_key`);--> statement-breakpoint
CREATE INDEX `site_assets_theme_id_idx` ON `site_assets` (`theme_id`);--> statement-breakpoint
CREATE TABLE `themes` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`version` text NOT NULL,
	`manifest_json` text NOT NULL,
	`source_css` text DEFAULT '' NOT NULL,
	`css` text DEFAULT '' NOT NULL,
	`asset_prefix` text NOT NULL,
	`imported_by_user_id` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`imported_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `tagline` text;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `logo_asset_id` text;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `favicon_asset_id` text;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `ogp_asset_id` text;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `active_theme_id` text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE `instance_settings` ADD `allow_blog_appearance_override` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `blogs` ADD `accent_color` text;--> statement-breakpoint
ALTER TABLE `blogs` ADD `header_image_asset_id` text;--> statement-breakpoint
ALTER TABLE `blogs` ADD `icon_asset_id` text;