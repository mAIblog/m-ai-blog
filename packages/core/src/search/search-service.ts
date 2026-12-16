import type { Id } from '../domain.ts';
import { notFound } from '../errors.ts';
import type { ServiceContext } from '../services/context.ts';
import {
  MAX_SEARCH_PAGE,
  normalizeTopic,
  parseSearchQuery,
  SEARCH_PAGE_SIZE,
  searchSnippet,
  type SearchQuery,
} from './query.ts';
import type { SearchHit } from './repository.ts';

export interface SearchResultItem extends SearchHit {
  /** Body text around the first word found; null when only the title matched. */
  snippet: string | null;
}

export type SearchResult =
  | {
      ok: true;
      text: string;
      terms: string[];
      page: number;
      items: SearchResultItem[];
      hasMore: boolean;
    }
  | { ok: false; reason: Extract<SearchQuery, { ok: false }>['reason'] | 'page_out_of_range' };

export interface TopicPage {
  topic: string;
  blog: { id: Id; handle: string; title: string } | null;
  page: number;
  items: SearchHit[];
  hasMore: boolean;
}

const clampPage = (page: number | undefined): number | null => {
  const n = page ?? 1;
  return Number.isInteger(n) && n >= 1 && n <= MAX_SEARCH_PAGE ? n : null;
};

/**
 * Site search and topic pages (design §4.3). Public read models: only delivered posts that are
 * still published (never drafts, previews, unpublished or deleted posts, nor posts in the
 * grace period before delivery).
 */
export class SearchService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  async search(
    raw: string | null | undefined,
    options: { page?: number } = {},
  ): Promise<SearchResult> {
    const query = parseSearchQuery(raw);
    if (!query.ok) return query;
    const page = clampPage(options.page);
    if (page === null) return { ok: false, reason: 'page_out_of_range' };
    const rows = await this.#ctx.repo.searchPosts({
      terms: query.terms,
      limit: SEARCH_PAGE_SIZE + 1,
      offset: (page - 1) * SEARCH_PAGE_SIZE,
    });
    const items = rows.slice(0, SEARCH_PAGE_SIZE).map(({ body, ...hit }) => ({
      ...hit,
      snippet: searchSnippet(body, query.terms),
    }));
    return {
      ok: true,
      text: query.text,
      terms: query.terms,
      page,
      items,
      hasMore: rows.length > SEARCH_PAGE_SIZE && page < MAX_SEARCH_PAGE,
    };
  }

  /** Posts with a topic, instance-wide or in the blog of `handle`. not_found for a bad topic or blog. */
  async topicPosts(
    rawTopic: string,
    options: { handle?: string; page?: number } = {},
  ): Promise<TopicPage> {
    const { repo } = this.#ctx;
    const topic = normalizeTopic(rawTopic);
    const page = clampPage(options.page);
    if (!topic || page === null) throw notFound('topic');
    let blog: TopicPage['blog'] = null;
    if (options.handle !== undefined) {
      const actor = await repo.findActorByHandle(options.handle);
      const record = actor ? await repo.getBlogByActorId(actor.id) : null;
      if (!actor || !record) throw notFound('blog');
      blog = { id: record.id, handle: actor.handle, title: record.title };
    }
    const rows = await repo.listTopicPosts({
      topic,
      ...(blog && { blogId: blog.id }),
      limit: SEARCH_PAGE_SIZE + 1,
      offset: (page - 1) * SEARCH_PAGE_SIZE,
    });
    return {
      topic,
      blog,
      page,
      items: rows.slice(0, SEARCH_PAGE_SIZE),
      hasMore: rows.length > SEARCH_PAGE_SIZE && page < MAX_SEARCH_PAGE,
    };
  }
}
