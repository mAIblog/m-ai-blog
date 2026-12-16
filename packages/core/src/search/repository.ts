import type { Id } from '../domain.ts';
import type { ActorRecord } from '../repository.ts';

/** A delivered post as search results and topic pages list it. */
export interface SearchHit {
  postId: Id;
  slug: string;
  title: string;
  excerpt: string | null;
  publishedAt: Date | null;
  author: { handle: string; displayName: string; kind: ActorRecord['kind'] };
}

/**
 * Reads of the search read models (search_documents, post_topics). Both hold delivered,
 * not-deleted posts only; the queries check the post again so a stale row never leaks.
 */
export interface SearchRepository {
  /** Every term must occur in the title or the body (substring, ASCII case-insensitive). */
  searchPosts(query: {
    terms: string[];
    limit: number;
    offset: number;
  }): Promise<(SearchHit & { body: string })[]>;
  /**
   * Published revisions (of posts not deleted) without a search text yet: revisions published
   * before migration 0020. Oldest first.
   */
  listRevisionsWithoutSearchText(
    limit: number,
  ): Promise<{ id: Id; html: string | null; bodyMd: string }[]>;
  countRevisionsWithoutSearchText(): Promise<number>;
  /** Newest first. `topic` is normalized (normalizeTopic). */
  listTopicPosts(query: {
    topic: string;
    blogId?: Id;
    limit: number;
    offset: number;
  }): Promise<SearchHit[]>;
}
