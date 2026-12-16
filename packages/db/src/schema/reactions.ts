import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { boolean } from './_boolean.ts';
import { createdAt, updatedAt } from './_columns.ts';
import { blogs } from './actors.ts';
import { users } from './auth.ts';
import { posts } from './content.ts';

// Emoji reactions of local users (design §7.7): one per user, post and emoji. Reactions from
// other servers are kept by the ActivityPub plugin (ap_reactions). Only counts are shown.
export const postReactions = sqliteTable(
  'post_reactions',
  {
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    blogId: text()
      .notNull()
      .references(() => blogs.id, { onDelete: 'cascade' }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // one of REACTION_EMOJIS (checked by the service)
    emoji: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.postId, t.userId, t.emoji] })],
);

// Per-blog switch; a blog without a row takes reactions.
export const blogReactionSettings = sqliteTable('blog_reaction_settings', {
  blogId: text()
    .primaryKey()
    .references(() => blogs.id, { onDelete: 'cascade' }),
  enabled: boolean().notNull().default(true),
  updatedByUserId: text().references(() => users.id, { onDelete: 'set null' }),
  updatedAt: updatedAt(),
});

// Reactions a user added in the current clock hour (window_start in ms), counted with one atomic
// upsert. Removing a reaction never lowers it, so toggling cannot get around the hourly limit.
// One row per user.
export const reactionRateWindows = sqliteTable('reaction_rate_windows', {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  windowStart: integer().notNull(),
  count: integer().notNull(),
});
