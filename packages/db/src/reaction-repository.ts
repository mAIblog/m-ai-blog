import type { ReactionEmoji, ReactionRepository } from '@m-ai-blog/core';
import { and, count, eq, sql } from 'drizzle-orm';
import type { AnyDatabase } from './repository.ts';
import * as schema from './schema/index.ts';

const { blogReactionSettings, postReactions } = schema;

export function createReactionRepository(db: AnyDatabase): ReactionRepository {
  return {
    async addPostReaction({ postId, blogId, userId, emoji, at, since, max }) {
      // One statement: inserted only while the user is under the hourly limit. ON CONFLICT
      // DO NOTHING keeps a second click (or a parallel one) from adding a duplicate.
      const rows = await db.all<{ post_id: string }>(sql`
        INSERT INTO post_reactions (post_id, blog_id, user_id, emoji, created_at)
        SELECT ${postId}, ${blogId}, ${userId}, ${emoji}, ${at.getTime()}
        WHERE (
          SELECT count(*) FROM post_reactions
          WHERE user_id = ${userId} AND created_at > ${since.getTime()}
        ) < ${max}
        ON CONFLICT (post_id, user_id, emoji) DO NOTHING
        RETURNING post_id`);
      if (rows.length > 0) return 'added';
      const existing = await db
        .select({ n: count() })
        .from(postReactions)
        .where(
          and(
            eq(postReactions.postId, postId),
            eq(postReactions.userId, userId),
            eq(postReactions.emoji, emoji),
          ),
        );
      return (existing[0]?.n ?? 0) > 0 ? 'exists' : 'rate_limited';
    },

    async removePostReaction({ postId, userId, emoji }) {
      const rows = await db
        .delete(postReactions)
        .where(
          and(
            eq(postReactions.postId, postId),
            eq(postReactions.userId, userId),
            eq(postReactions.emoji, emoji),
          ),
        )
        .returning({ postId: postReactions.postId });
      return rows.length > 0;
    },

    async countPostReactions(postId) {
      const rows = await db
        .select({ emoji: postReactions.emoji, n: count() })
        .from(postReactions)
        .where(eq(postReactions.postId, postId))
        .groupBy(postReactions.emoji);
      return Object.fromEntries(rows.map((r) => [r.emoji, r.n]));
    },

    async listUserPostReactions(postId, userId) {
      const rows = await db
        .select({ emoji: postReactions.emoji })
        .from(postReactions)
        .where(and(eq(postReactions.postId, postId), eq(postReactions.userId, userId)));
      return rows.map((r) => r.emoji as ReactionEmoji);
    },

    async getBlogReactionsEnabled(blogId) {
      const rows = await db
        .select({ enabled: blogReactionSettings.enabled })
        .from(blogReactionSettings)
        .where(eq(blogReactionSettings.blogId, blogId))
        .limit(1);
      return rows[0]?.enabled ?? true;
    },

    async setBlogReactionsEnabled(blogId, enabled, updatedByUserId) {
      await db
        .insert(blogReactionSettings)
        .values({ blogId, enabled, updatedByUserId })
        .onConflictDoUpdate({
          target: blogReactionSettings.blogId,
          set: { enabled, updatedByUserId, updatedAt: new Date() },
        });
    },
  };
}
