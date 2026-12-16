import type { ReactionEmoji, ReactionRepository } from '@m-ai-blog/core';
import { and, count, eq, sql } from 'drizzle-orm';
import type { AnyDatabase } from './repository.ts';
import * as schema from './schema/index.ts';

const { blogReactionSettings, postReactions, reactionRateWindows } = schema;

export function createReactionRepository(db: AnyDatabase): ReactionRepository {
  return {
    async addPostReaction({ postId, blogId, userId, emoji, at, windowStart, max }) {
      // Count the attempt first. SET reads the row as it was before the update, so both
      // expressions see the old window; parallel requests each get a distinct count.
      const sameWindow = sql`${reactionRateWindows.windowStart} = ${windowStart}`;
      const hit = await db
        .insert(reactionRateWindows)
        .values({ userId, windowStart, count: 1 })
        .onConflictDoUpdate({
          target: reactionRateWindows.userId,
          set: {
            count: sql`CASE WHEN ${sameWindow} THEN ${reactionRateWindows.count} + 1 ELSE 1 END`,
            windowStart,
          },
        })
        .returning({ count: reactionRateWindows.count });
      const used = hit[0]?.count;
      if (used === undefined) throw new Error('reaction counter upsert returned no row');
      if (used > max) return 'rate_limited';
      // ON CONFLICT DO NOTHING keeps a second click (or a parallel one) from adding a duplicate.
      const rows = await db
        .insert(postReactions)
        .values({ postId, blogId, userId, emoji, createdAt: at })
        .onConflictDoNothing()
        .returning({ postId: postReactions.postId });
      return rows.length > 0 ? 'added' : 'exists';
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
