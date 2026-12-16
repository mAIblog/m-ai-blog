import { index, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { timestampMs } from './_columns.ts';
import { blogs } from './actors.ts';
import { posts } from './content.ts';

// Read models for site search and topic pages (design §4.3). Both hold only delivered,
// not-deleted posts with a published revision, and are kept in sync by SQL triggers on
// `posts` (migration 0020): the application never writes them. Plain tables, not FTS5
// virtual tables, so `wrangler d1 export` keeps working.
export const searchDocuments = sqliteTable(
  'search_documents',
  {
    postId: text()
      .primaryKey()
      .references(() => posts.id, { onDelete: 'cascade' }),
    blogId: text()
      .notNull()
      .references(() => blogs.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    body: text().notNull(),
    publishedAt: timestampMs(),
  },
  (t) => [index('search_documents_published_idx').on(t.publishedAt)],
);

export const postTopics = sqliteTable(
  'post_topics',
  {
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    blogId: text()
      .notNull()
      .references(() => blogs.id, { onDelete: 'cascade' }),
    // trimmed, ASCII-lowercased (normalizeTopic in @m-ai-blog/core does the same)
    topic: text().notNull(),
    publishedAt: timestampMs(),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.topic] }),
    index('post_topics_topic_idx').on(t.topic, t.publishedAt),
    index('post_topics_blog_topic_idx').on(t.blogId, t.topic, t.publishedAt),
  ],
);
