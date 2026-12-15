import type { AccountRepository } from '@m-ai-blog/core';
import { and, count, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { AnyDatabase } from './repository.ts';
import * as schema from './schema/index.ts';

const { actors, approvals, auditLog, inboxItems, posts, revisions } = schema;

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
  };
}
