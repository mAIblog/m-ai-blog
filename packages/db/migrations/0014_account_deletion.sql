-- D1 keeps foreign keys on during a migration (PRAGMA foreign_keys has no effect there), so the
-- checks are deferred to the end of the transaction while approvals is rebuilt.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `__new_approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`blog_id` text NOT NULL,
	`revision_id` text NOT NULL,
	`approved_by` text,
	`agent_client_id` text,
	`approved_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`invalidated_at` integer,
	FOREIGN KEY (`blog_id`) REFERENCES `blogs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`revision_id`) REFERENCES `revisions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_approvals`("id", "blog_id", "revision_id", "approved_by", "agent_client_id", "approved_at", "invalidated_at") SELECT "id", "blog_id", "revision_id", "approved_by", "agent_client_id", "approved_at", "invalidated_at" FROM `approvals`;--> statement-breakpoint
DROP TABLE `approvals`;--> statement-breakpoint
ALTER TABLE `__new_approvals` RENAME TO `approvals`;--> statement-breakpoint
CREATE INDEX `approvals_revision_idx` ON `approvals` (`revision_id`);--> statement-breakpoint
CREATE TABLE `reauth_attempts` (
	`user_id` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`window_started_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
