ALTER TABLE `instance_settings` ADD `allow_agent_expedite` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `posts` ADD `federation_state` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `federation_due_at` integer;--> statement-breakpoint
ALTER TABLE `agent_policies` ADD `agent_site_publish` text DEFAULT 'after_grace' NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_policies` ADD `allow_agent_expedite` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- Posts published before this migration already reached other servers and RSS.
UPDATE `posts` SET `federation_state` = 'delivered' WHERE `published_revision_id` IS NOT NULL;
