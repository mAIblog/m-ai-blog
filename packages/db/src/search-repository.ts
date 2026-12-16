import { escapeLike, type ActorRecord, type SearchRepository } from '@m-ai-blog/core';
import { and, asc, count, desc, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { AnyDatabase } from './repository.ts';
import * as schema from './schema/index.ts';

const { actors, blogs, posts, postTopics, revisions, searchDocuments } = schema;

/** Checked again at read time, so a stale read-model row can never show a hidden post. */
const visible = and(
  isNull(posts.deletedAt),
  isNotNull(posts.publishedRevisionId),
  eq(posts.federationState, 'delivered'),
);

const likePattern = (term: string) => `%${escapeLike(term)}%`;
const like = (column: SQLiteColumn, term: string): SQL =>
  sql`${column} LIKE ${likePattern(term)} ESCAPE '\\'`;

const hitColumns = {
  postId: posts.id,
  slug: posts.slug,
  title: revisions.title,
  excerpt: revisions.excerpt,
  publishedAt: posts.publishedAt,
  handle: actors.handle,
  displayName: actors.displayName,
  kind: actors.kind,
};

const toHit = <T extends { handle: string; displayName: string; kind: ActorRecord['kind'] }>({
  handle,
  displayName,
  kind,
  ...rest
}: T) => ({ ...rest, author: { handle, displayName, kind } });

export function createSearchRepository(db: AnyDatabase): SearchRepository {
  return {
    async searchPosts(query) {
      if (query.terms.length === 0) return [];
      const matches = query.terms.map(
        (term) =>
          sql`(${like(searchDocuments.title, term)} OR ${like(searchDocuments.body, term)})`,
      );
      // Posts with more of the words in the title first, then the newest.
      const titleHits = sql.join(
        query.terms.map((term) => sql`(${like(searchDocuments.title, term)})`),
        sql` + `,
      );
      const rows = await db
        .select({ ...hitColumns, body: searchDocuments.body })
        .from(searchDocuments)
        .innerJoin(posts, eq(posts.id, searchDocuments.postId))
        .innerJoin(revisions, eq(revisions.id, posts.publishedRevisionId))
        .innerJoin(blogs, eq(blogs.id, posts.blogId))
        .innerJoin(actors, eq(actors.id, blogs.actorId))
        .where(and(visible, ...matches))
        .orderBy(desc(titleHits), desc(searchDocuments.publishedAt), asc(posts.id))
        .limit(query.limit)
        .offset(query.offset);
      return rows.map(toHit);
    },

    async listRevisionsWithoutSearchText(limit) {
      return db
        .select({ id: revisions.id, html: revisions.html, bodyMd: revisions.bodyMd })
        .from(revisions)
        .innerJoin(posts, eq(posts.publishedRevisionId, revisions.id))
        .where(and(isNull(revisions.searchText), isNull(posts.deletedAt)))
        .orderBy(asc(revisions.createdAt), asc(revisions.id))
        .limit(limit);
    },

    async countRevisionsWithoutSearchText() {
      const rows = await db
        .select({ n: count() })
        .from(revisions)
        .innerJoin(posts, eq(posts.publishedRevisionId, revisions.id))
        .where(and(isNull(revisions.searchText), isNull(posts.deletedAt)));
      return rows[0]?.n ?? 0;
    },

    async listTopicPosts(query) {
      const conditions: (SQL | undefined)[] = [visible, eq(postTopics.topic, query.topic)];
      if (query.blogId) conditions.push(eq(postTopics.blogId, query.blogId));
      const rows = await db
        .select(hitColumns)
        .from(postTopics)
        .innerJoin(posts, eq(posts.id, postTopics.postId))
        .innerJoin(revisions, eq(revisions.id, posts.publishedRevisionId))
        .innerJoin(blogs, eq(blogs.id, posts.blogId))
        .innerJoin(actors, eq(actors.id, blogs.actorId))
        .where(and(...conditions))
        .orderBy(desc(postTopics.publishedAt), asc(posts.id))
        .limit(query.limit)
        .offset(query.offset);
      return rows.map(toHit);
    },
  };
}
