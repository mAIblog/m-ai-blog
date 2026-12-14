ALTER TABLE `inbox_items` ADD `author_uri` text;--> statement-breakpoint
CREATE INDEX `inbox_items_object_idx` ON `inbox_items` (`object_uri`);