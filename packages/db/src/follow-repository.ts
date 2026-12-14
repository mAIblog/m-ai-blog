import { and, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  DomainError,
  type FollowRecord,
  type FollowRepository,
  type FollowTargetRef,
  type InboxItemRecord,
  type RemoteActorRecord,
} from '@m-ai-blog/core';
import * as schema from './schema/index.ts';
import type { AnyDatabase } from './repository.ts';

const { actors, follows, inboxItems, posts, remoteActors, revisions, users } = schema;

const remoteActorColumns = {
  id: remoteActors.id,
  uri: remoteActors.uri,
  handle: remoteActors.handle,
  host: remoteActors.host,
  type: remoteActors.type,
  displayName: remoteActors.displayName,
  url: remoteActors.url,
  inboxUrl: remoteActors.inboxUrl,
  sharedInboxUrl: remoteActors.sharedInboxUrl,
  softwareName: remoteActors.softwareName,
  fetchedAt: remoteActors.fetchedAt,
};

const actorColumns = {
  id: actors.id,
  kind: actors.kind,
  handle: actors.handle,
  displayName: actors.displayName,
  summary: actors.summary,
  userId: actors.userId,
};

const isUniqueViolation = (error: unknown): boolean => {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    if (/UNIQUE constraint failed|SQLITE_CONSTRAINT_(UNIQUE|PRIMARYKEY)/.test(e.message))
      return true;
  }
  return false;
};

const targetCondition = (target: FollowTargetRef) =>
  'localBlogId' in target
    ? eq(follows.localBlogId, target.localBlogId)
    : eq(follows.remoteActorId, target.remoteActorId);

export function createFollowRepository(db: AnyDatabase): FollowRepository {
  return {
    async getFollow(id) {
      const rows = await db.select().from(follows).where(eq(follows.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async findFollow(userId, target) {
      const rows = await db
        .select()
        .from(follows)
        .where(and(eq(follows.followerUserId, userId), targetCondition(target)))
        .limit(1);
      return rows[0] ?? null;
    },

    async insertFollow(input) {
      try {
        const rows = await db
          .insert(follows)
          .values({ ...input, activityUri: input.activityUri ?? null })
          .returning();
        return rows[0] as FollowRecord;
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new DomainError('conflict', 'already following', { reason: 'follow_exists' });
        }
        throw error;
      }
    },

    async updateFollow(id, patch) {
      const rows = await db.update(follows).set(patch).where(eq(follows.id, id)).returning();
      return rows[0] ?? null;
    },

    async deleteFollow(id) {
      await db.delete(follows).where(eq(follows.id, id));
    },

    async listFollowsByUser(userId) {
      return db
        .select()
        .from(follows)
        .where(eq(follows.followerUserId, userId))
        .orderBy(desc(follows.createdAt));
    },

    async listLocalFollowers(blogId, limit) {
      return db
        .select({
          followId: follows.id,
          userId: users.id,
          name: users.name,
          handle: actors.handle,
          createdAt: follows.createdAt,
        })
        .from(follows)
        .innerJoin(users, eq(users.id, follows.followerUserId))
        .leftJoin(actors, eq(actors.userId, users.id))
        .where(eq(follows.localBlogId, blogId))
        .orderBy(desc(follows.createdAt))
        .limit(limit);
    },

    async countLocalFollowers(blogId) {
      const rows = await db
        .select({ n: count() })
        .from(follows)
        .where(eq(follows.localBlogId, blogId));
      return rows[0]?.n ?? 0;
    },

    async listFollowsOfRemoteActor(remoteActorId) {
      return db.select().from(follows).where(eq(follows.remoteActorId, remoteActorId));
    },

    async getRemoteActor(id) {
      const rows = await db
        .select(remoteActorColumns)
        .from(remoteActors)
        .where(eq(remoteActors.id, id))
        .limit(1);
      return rows[0] ?? null;
    },

    async getRemoteActors(ids) {
      if (ids.length === 0) return [];
      return db.select(remoteActorColumns).from(remoteActors).where(inArray(remoteActors.id, ids));
    },

    async findRemoteActorByUri(uri) {
      const rows = await db
        .select(remoteActorColumns)
        .from(remoteActors)
        .where(eq(remoteActors.uri, uri))
        .limit(1);
      return rows[0] ?? null;
    },

    async upsertRemoteActor(input) {
      const rows = await db
        .insert(remoteActors)
        .values(input)
        .onConflictDoUpdate({
          target: remoteActors.uri,
          set: {
            handle: input.handle,
            host: input.host,
            type: input.type,
            displayName: input.displayName,
            url: input.url,
            inboxUrl: input.inboxUrl,
            sharedInboxUrl: input.sharedInboxUrl,
            // Keep what an earlier NodeInfo lookup found when this one has no answer.
            softwareName: sql`coalesce(${input.softwareName}, ${remoteActors.softwareName})`,
            fetchedAt: input.fetchedAt,
          },
        })
        .returning(remoteActorColumns);
      return rows[0] as RemoteActorRecord;
    },

    async saveAuthoredInboxItem(input) {
      const rows = await db
        .insert(inboxItems)
        .values(input)
        .onConflictDoUpdate({
          target: [inboxItems.userId, inboxItems.objectUri],
          // Only the author of the stored copy may replace it.
          setWhere: eq(inboxItems.authorUri, input.authorUri),
          set: {
            remoteActorId: input.remoteActorId,
            activityType: input.activityType,
            url: input.url,
            title: input.title,
            summary: input.summary,
            contentHtml: input.contentHtml,
            publishedAt: input.publishedAt,
          },
        })
        .returning();
      return (rows[0] as InboxItemRecord | undefined) ?? null;
    },

    async addBoostedInboxItem(input) {
      const rows = await db
        .insert(inboxItems)
        .values(input)
        .onConflictDoNothing({ target: [inboxItems.userId, inboxItems.objectUri] })
        .returning();
      return (rows[0] as InboxItemRecord | undefined) ?? null;
    },

    async updateInboxItemsByAuthor(objectUri, authorUri, content) {
      const rows = await db
        .update(inboxItems)
        .set(content)
        .where(and(eq(inboxItems.objectUri, objectUri), eq(inboxItems.authorUri, authorUri)))
        .returning({ id: inboxItems.id });
      return rows.length;
    },

    async reassignInboxItems(objectUri, authorUri, content) {
      const rows = await db
        .update(inboxItems)
        .set({ ...content, authorUri })
        .where(eq(inboxItems.objectUri, objectUri))
        .returning({ id: inboxItems.id });
      return rows.length;
    },

    async deleteInboxItemsByAuthor(objectUri, authorUri) {
      // Rows without a recorded author (stored before the column existed) count as
      // authored by the actor that delivered them.
      const deliveredByAuthor = db
        .select({ id: remoteActors.id })
        .from(remoteActors)
        .where(eq(remoteActors.uri, authorUri));
      const rows = await db
        .delete(inboxItems)
        .where(
          and(
            eq(inboxItems.objectUri, objectUri),
            or(
              eq(inboxItems.authorUri, authorUri),
              and(
                isNull(inboxItems.authorUri),
                inArray(inboxItems.remoteActorId, deliveredByAuthor),
              ),
            ),
          ),
        )
        .returning({ id: inboxItems.id });
      return rows.length;
    },

    async deleteBoostedInboxItems(objectUri, remoteActorId) {
      const rows = await db
        .delete(inboxItems)
        .where(
          and(
            eq(inboxItems.objectUri, objectUri),
            eq(inboxItems.remoteActorId, remoteActorId),
            eq(inboxItems.activityType, 'Announce'),
          ),
        )
        .returning({ id: inboxItems.id });
      return rows.length;
    },

    async deleteInboxItemsOfActor(userId, remoteActorId) {
      const rows = await db
        .delete(inboxItems)
        .where(and(eq(inboxItems.userId, userId), eq(inboxItems.remoteActorId, remoteActorId)))
        .returning({ id: inboxItems.id });
      return rows.length;
    },

    async listInboxItems(userId, limit) {
      return db
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.userId, userId))
        .orderBy(
          desc(sql`coalesce(${inboxItems.publishedAt}, ${inboxItems.receivedAt})`),
          desc(inboxItems.receivedAt),
        )
        .limit(limit);
    },

    async listPublishedEntriesForBlogs(blogIds, limit) {
      if (blogIds.length === 0) return [];
      return db
        .select({ post: posts, revision: revisions, actor: actorColumns })
        .from(posts)
        .innerJoin(revisions, eq(revisions.id, posts.publishedRevisionId))
        .innerJoin(actors, eq(actors.id, posts.ownerActorId))
        .where(and(isNull(posts.deletedAt), inArray(posts.blogId, blogIds)))
        .orderBy(desc(posts.publishedAt), desc(revisions.publishedAt))
        .limit(limit);
    },
  };
}
