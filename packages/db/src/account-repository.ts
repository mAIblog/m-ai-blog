import type { AccountRepository } from '@m-ai-blog/core';
import { and, count, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { AnyDatabase } from './repository.ts';
import * as schema from './schema/index.ts';

const { actors, approvals, auditLog, inboxItems, posts, reauthAttempts, revisions } = schema;

export function createAccountRepository(db: AnyDatabase): AccountRepository {
  return {
    async listFederatedPostIds(blogId) {
      const rows = await db
        .select({ id: posts.id })
        .from(posts)
        .where(
          and(
            eq(posts.blogId, blogId),
            isNull(posts.deletedAt),
            isNotNull(posts.publishedRevisionId),
            eq(posts.federationState, 'delivered'),
          ),
        );
      return rows.map((r) => r.id);
    },

    async countPostsOfBlog(blogId) {
      const rows = await db
        .select({ n: count() })
        .from(posts)
        .where(and(eq(posts.blogId, blogId), isNull(posts.deletedAt)));
      return rows[0]?.n ?? 0;
    },

    async withdrawApprovalsOf(userId, at) {
      const active = await db
        .select({ id: approvals.id, postId: posts.id })
        .from(approvals)
        .innerJoin(revisions, eq(revisions.id, approvals.revisionId))
        .innerJoin(posts, eq(posts.id, revisions.postId))
        .where(
          and(
            eq(approvals.approvedBy, userId),
            isNull(approvals.invalidatedAt),
            eq(posts.status, 'scheduled'),
          ),
        );
      if (active.length === 0) return [];
      await db
        .update(approvals)
        .set({ invalidatedAt: at })
        .where(
          inArray(
            approvals.id,
            active.map((a) => a.id),
          ),
        );
      const postIds = [...new Set(active.map((a) => a.postId))];
      await db
        .update(posts)
        .set({ status: 'awaiting_approval', scheduledAt: null, updatedAt: at })
        .where(and(inArray(posts.id, postIds), eq(posts.status, 'scheduled')));
      return postIds;
    },

    async purgeActor(actorId, blogId) {
      if (blogId) {
        // Would otherwise stay behind with blog_id set to null (ON DELETE SET NULL).
        await db.delete(auditLog).where(eq(auditLog.blogId, blogId));
        await db.delete(inboxItems).where(eq(inboxItems.localBlogId, blogId));
      }
      await db.delete(actors).where(eq(actors.id, actorId));
    },

    async hitReauthAttempt(userId, at, windowMs) {
      const now = at.getTime();
      const expired = sql`${reauthAttempts.windowStartedAt} <= ${now - windowMs}`;
      // SET reads the row as it was before the update, so both CASEs see the old window.
      const rows = await db
        .insert(reauthAttempts)
        .values({ userId, count: 1, windowStartedAt: at })
        .onConflictDoUpdate({
          target: reauthAttempts.userId,
          set: {
            count: sql`CASE WHEN ${expired} THEN 1 ELSE ${reauthAttempts.count} + 1 END`,
            windowStartedAt: sql`CASE WHEN ${expired} THEN ${now} ELSE ${reauthAttempts.windowStartedAt} END`,
          },
        })
        .returning({ count: reauthAttempts.count });
      const hit = rows[0]?.count;
      if (hit === undefined) throw new Error('reauth attempt upsert returned no row');
      return hit;
    },

    async clearReauthAttempts(userId) {
      await db.delete(reauthAttempts).where(eq(reauthAttempts.userId, userId));
    },
  };
}
