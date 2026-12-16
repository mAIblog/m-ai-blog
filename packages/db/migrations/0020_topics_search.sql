CREATE TABLE `post_topics` (
	`post_id` text NOT NULL,
	`blog_id` text NOT NULL,
	`topic` text NOT NULL,
	`published_at` integer,
	PRIMARY KEY(`post_id`, `topic`),
	FOREIGN KEY (`post_id`) REFERENCES `posts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`blog_id`) REFERENCES `blogs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `post_topics_topic_idx` ON `post_topics` (`topic`,`published_at`);--> statement-breakpoint
CREATE INDEX `post_topics_blog_topic_idx` ON `post_topics` (`blog_id`,`topic`,`published_at`);--> statement-breakpoint
CREATE TABLE `search_documents` (
	`post_id` text PRIMARY KEY NOT NULL,
	`blog_id` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`published_at` integer,
	FOREIGN KEY (`post_id`) REFERENCES `posts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`blog_id`) REFERENCES `blogs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `search_documents_published_idx` ON `search_documents` (`published_at`);--> statement-breakpoint
ALTER TABLE `revisions` ADD `search_text` text;
--> statement-breakpoint
-- Hand-written below (drizzle-kit cannot express triggers). search_documents and post_topics
-- mirror delivered, not-deleted posts with a published revision (design §4.3).
-- The body is revisions.search_text (plain text of the sanitized HTML, set at publish), never the
-- Markdown source; deleting a post
-- or a blog removes its rows through the foreign keys.
CREATE TRIGGER `posts_search_after_insert` AFTER INSERT ON `posts`
WHEN NEW.published_revision_id IS NOT NULL
BEGIN
	DELETE FROM search_documents WHERE post_id = NEW.id;
	INSERT INTO search_documents (post_id, blog_id, title, body, published_at)
	SELECT p.id, p.blog_id, r.title, coalesce(r.search_text, ''), p.published_at
	FROM posts p INNER JOIN revisions r ON r.id = p.published_revision_id
	WHERE p.id = NEW.id AND p.deleted_at IS NULL AND p.federation_state = 'delivered';
	DELETE FROM post_topics WHERE post_id = NEW.id;
	INSERT OR IGNORE INTO post_topics (post_id, blog_id, topic, published_at)
	SELECT p.id, p.blog_id, lower(trim(t.value)), p.published_at
	FROM posts p INNER JOIN revisions r ON r.id = p.published_revision_id, json_each(CASE WHEN json_valid(r.frontmatter_json) THEN CASE WHEN json_type(r.frontmatter_json, '$.topics') = 'array' THEN json_extract(r.frontmatter_json, '$.topics') END END) t
	WHERE p.id = NEW.id AND p.deleted_at IS NULL AND p.federation_state = 'delivered'
		AND t.type = 'text' AND trim(t.value) <> '' AND length(trim(t.value)) <= 64;
END;
--> statement-breakpoint
CREATE TRIGGER `posts_search_after_update`
AFTER UPDATE OF published_revision_id, federation_state, deleted_at, published_at ON `posts`
WHEN OLD.published_revision_id IS NOT NEW.published_revision_id
	OR OLD.federation_state IS NOT NEW.federation_state
	OR OLD.deleted_at IS NOT NEW.deleted_at
	OR OLD.published_at IS NOT NEW.published_at
BEGIN
	DELETE FROM search_documents WHERE post_id = NEW.id;
	INSERT INTO search_documents (post_id, blog_id, title, body, published_at)
	SELECT p.id, p.blog_id, r.title, coalesce(r.search_text, ''), p.published_at
	FROM posts p INNER JOIN revisions r ON r.id = p.published_revision_id
	WHERE p.id = NEW.id AND p.deleted_at IS NULL AND p.federation_state = 'delivered';
	DELETE FROM post_topics WHERE post_id = NEW.id;
	INSERT OR IGNORE INTO post_topics (post_id, blog_id, topic, published_at)
	SELECT p.id, p.blog_id, lower(trim(t.value)), p.published_at
	FROM posts p INNER JOIN revisions r ON r.id = p.published_revision_id, json_each(CASE WHEN json_valid(r.frontmatter_json) THEN CASE WHEN json_type(r.frontmatter_json, '$.topics') = 'array' THEN json_extract(r.frontmatter_json, '$.topics') END END) t
	WHERE p.id = NEW.id AND p.deleted_at IS NULL AND p.federation_state = 'delivered'
		AND t.type = 'text' AND trim(t.value) <> '' AND length(trim(t.value)) <= 64;
END;
--> statement-breakpoint
-- A published revision's search text set later (the admin reindex of revisions published before
-- this migration) reaches its search document.
CREATE TRIGGER `revisions_search_text_after_update` AFTER UPDATE OF search_text ON `revisions`
WHEN OLD.search_text IS NOT NEW.search_text
BEGIN
	UPDATE search_documents SET body = coalesce(NEW.search_text, '')
	WHERE post_id = NEW.post_id
		AND EXISTS (SELECT 1 FROM posts p WHERE p.id = NEW.post_id AND p.published_revision_id = NEW.id);
END;
--> statement-breakpoint
-- Index the posts that are already delivered. Their revisions have no search_text yet, so only
-- titles are searchable until an admin runs the reindex (サイト設定「検索の索引」).
INSERT INTO search_documents (post_id, blog_id, title, body, published_at)
SELECT p.id, p.blog_id, r.title, coalesce(r.search_text, ''), p.published_at
	FROM posts p INNER JOIN revisions r ON r.id = p.published_revision_id
	WHERE p.deleted_at IS NULL AND p.federation_state = 'delivered';
--> statement-breakpoint
INSERT OR IGNORE INTO post_topics (post_id, blog_id, topic, published_at)
SELECT p.id, p.blog_id, lower(trim(t.value)), p.published_at
	FROM posts p INNER JOIN revisions r ON r.id = p.published_revision_id, json_each(CASE WHEN json_valid(r.frontmatter_json) THEN CASE WHEN json_type(r.frontmatter_json, '$.topics') = 'array' THEN json_extract(r.frontmatter_json, '$.topics') END END) t
	WHERE p.deleted_at IS NULL AND p.federation_state = 'delivered'
		AND t.type = 'text' AND trim(t.value) <> '' AND length(trim(t.value)) <= 64;