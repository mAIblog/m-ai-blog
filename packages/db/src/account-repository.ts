import type { AccountRepository } from '@m-ai-blog/core';
import { and, count, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import type { AnyDatabase } from './repository.ts';
import { ACCOUNT_DELETED_NOTE } from './moderation-repository.ts';
import * as schema from './schema/index.ts';

const {
  actors,
  approvals,
  auditLog,
  inboxItems,
  orgMembers,
  postReactions,
  posts,
  reauthAttempts,
  reports,
  revisions,
  userBlocks,
  users,
} = schema;

type Batch = (statements: BatchItem<'sqlite'>[]) => Promise<unknown[]>;

/** D1 and the sqlite-proxy test driver both have batch (one transaction); the base type does not. */
const batchOf = (db: AnyDatabase): Batch => {
  const batch = (db as unknown as { batch?: Batch }).batch;
  if (typeof batch !== 'function') throw new Error('the database driver has no batch');
  return batch.bind(db) as Batch;
};

/**
 * The account may go: the user exists, is not the last active admin, is not the only owner of
 * an org that has other members, and nobody joined the orgs that go with it. Every statement of
 * the deletion carries it and SQLite reads it inside the batch's transaction, so it is decided
 * once for the whole batch: deleting the user's own rows never turns it from true to false,
 * and when it is false no statement changes anything.
 */
const accountDeletionGuard = (userId: string, orgActorIds: string[]): SQL => {
  const joined =
    orgActorIds.length > 0
      ? sql` AND NOT EXISTS (SELECT 1 FROM ${orgMembers} AS j WHERE j.org_actor_id IN (${sql.join(
          orgActorIds.map((id) => sql`${id}`),
          sql`, `,
        )}) AND j.user_id <> ${userId})`
      : sql``;
  return sql`(EXISTS (SELECT 1 FROM ${users} AS u WHERE u.id = ${userId}) AND (NOT EXISTS (SELECT 1 FROM ${users} AS u WHERE u.id = ${userId} AND u.role = 'admin' AND u.status = 'active') OR (SELECT count(*) FROM ${users} AS u WHERE u.role = 'admin' AND u.status = 'active' AND u.id <> ${userId}) >= 1) AND NOT EXISTS (SELECT 1 FROM ${orgMembers} AS m WHERE m.user_id = ${userId} AND m.role = 'owner' AND EXISTS (SELECT 1 FROM ${orgMembers} AS o WHERE o.org_actor_id = m.org_actor_id AND o.user_id <> ${userId}) AND NOT EXISTS (SELECT 1 FROM ${orgMembers} AS o WHERE o.org_actor_id = m.org_actor_id AND o.role = 'owner' AND o.user_id <> ${userId}))${joined})`;
};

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

    async deleteAccountGuarded({ userId, purge, at }) {
      const guard = accountDeletionGuard(
        userId,
        purge.filter((p) => p.org).map((p) => p.actorId),
      );
      const scheduledRevisions = db
        .select({ id: revisions.id })
        .from(revisions)
        .innerJoin(posts, eq(posts.id, revisions.postId))
        .where(eq(posts.status, 'scheduled'));
      const withdrawnPosts = db
        .select({ id: revisions.postId })
        .from(approvals)
        .innerJoin(revisions, eq(revisions.id, approvals.revisionId))
        .where(and(eq(approvals.approvedBy, userId), eq(approvals.invalidatedAt, at)));
      const statements: BatchItem<'sqlite'>[] = [
        // Scheduled posts the user approved wait for another approver instead.
        db
          .update(approvals)
          .set({ invalidatedAt: at })
          .where(
            and(
              eq(approvals.approvedBy, userId),
              isNull(approvals.invalidatedAt),
              inArray(approvals.revisionId, scheduledRevisions),
              guard,
            ),
          ),
        db
          .update(posts)
          .set({ status: 'awaiting_approval', scheduledAt: null, updatedAt: at })
          .where(and(eq(posts.status, 'scheduled'), inArray(posts.id, withdrawnPosts), guard)),
      ];
      for (const { actorId, blogId } of purge) {
        if (blogId) {
          // Reports about the blog stay for the admins without the deleted content (§7.6).
          statements.push(
            db
              .update(reports)
              .set({
                status: 'resolved',
                resolutionAction: 'none',
                resolutionNote: ACCOUNT_DELETED_NOTE,
                resolvedAt: at,
              })
              .where(and(eq(reports.blogId, blogId), eq(reports.status, 'open'), guard)),
          );
          statements.push(
            db
              .update(reports)
              .set({ snapshot: null })
              .where(and(eq(reports.blogId, blogId), guard)),
          );
          // Would otherwise stay behind with blog_id set to null (ON DELETE SET NULL).
          statements.push(db.delete(auditLog).where(and(eq(auditLog.blogId, blogId), guard)));
          statements.push(
            db.delete(inboxItems).where(and(eq(inboxItems.localBlogId, blogId), guard)),
          );
          // Reactions others left on the blog's posts (the posts cascade too; explicit here).
          statements.push(
            db.delete(postReactions).where(and(eq(postReactions.blogId, blogId), guard)),
          );
        }
        statements.push(db.delete(actors).where(and(eq(actors.id, actorId), guard)));
      }
      // The user's blocks go, and the reports they filed lose their free text (§7.6).
      statements.push(db.delete(userBlocks).where(and(eq(userBlocks.userId, userId), guard)));
      // The user's own reactions go too (design §7.7); counts on other blogs drop by them.
      statements.push(db.delete(postReactions).where(and(eq(postReactions.userId, userId), guard)));
      statements.push(
        db
          .update(reports)
          .set({ comment: null })
          .where(and(eq(reports.reporterUserId, userId), guard)),
      );
      const last = db
        .delete(users)
        .where(and(eq(users.id, userId), guard))
        .returning({ id: users.id });
      const results = await batchOf(db)([...statements, last]);
      const deleted = results.at(-1) as Array<{ id: string }> | undefined;
      return deleted?.length === 1;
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
