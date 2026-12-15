import { DomainError } from '@m-ai-blog/core';
import { FetchFailedError, type SafeFetcher } from '../fetcher.ts';
import type { SourceArticle } from '../types.ts';
import { parseZennDate } from './repo.ts';

// Zenn's unofficial API (the one zenn.dev itself uses). It can change or disappear at any time, so
// every failure says so and points to the GitHub (zenn-cli) import instead.

const API = 'https://zenn.dev/api/articles';
const MAX_PAGES = 60;
const MAX_JSON_BYTES = 5 * 1024 * 1024;

export const ZENN_USERNAME_RE = /^[A-Za-z0-9_]{1,64}$/;
const ZENN_SLUG_RE = /^[A-Za-z0-9_-]{1,100}$/;

const GITHUB_HINT =
  'Zenn の非公式 API から取得できませんでした。GitHub 連携リポジトリ (zenn-cli 形式) の URL か zip での取り込みをお試しください。';

export function zennApiError(error: unknown, what: string): DomainError {
  // Not 404: a 404 from a plugin route falls through to the regular handler.
  if (error instanceof FetchFailedError && error.status === 404) {
    return new DomainError('validation', `${what} was not found on Zenn`, {
      reason: 'zenn_not_found',
      hint: GITHUB_HINT,
    });
  }
  if (error instanceof DomainError && error.details?.reason === 'url_not_allowed') return error;
  return new DomainError('invalid_state', `the Zenn API did not answer as expected (${what})`, {
    reason: 'zenn_api_unavailable',
    hint: GITHUB_HINT,
  });
}

interface ListedArticle {
  slug: string;
  title: string;
  emoji: string | null;
  article_type: string | null;
  published_at: string | null;
  path: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes));
}

function listedArticle(value: unknown): ListedArticle | null {
  if (!isRecord(value)) return null;
  const slug = str(value.slug);
  if (!slug || !ZENN_SLUG_RE.test(slug)) return null;
  return {
    slug,
    title: str(value.title) ?? slug,
    emoji: str(value.emoji),
    article_type: str(value.article_type),
    published_at: str(value.published_at),
    path: str(value.path),
  };
}

const articleUrl = (path: string | null, username: string, slug: string): string =>
  path && /^\/[A-Za-z0-9_/-]+$/.test(path)
    ? `https://zenn.dev${path}`
    : `https://zenn.dev/${username}/articles/${slug}`;

const typeOf = (value: string | null): 'tech' | 'idea' | null =>
  value === 'tech' || value === 'idea' ? value : null;

/**
 * The public articles of a Zenn user, newest first (at most `max`). Bodies are fetched later
 * (fetchArticleBody), a few per queue message.
 */
export async function listUserArticles(
  fetcher: SafeFetcher,
  username: string,
  max: number,
): Promise<{ articles: SourceArticle[]; truncated: boolean }> {
  if (!ZENN_USERNAME_RE.test(username)) {
    throw new DomainError('validation', 'invalid Zenn username', { reason: 'invalid_username' });
  }
  const articles: SourceArticle[] = [];
  let page: number | null = 1;
  let truncated = false;
  for (let n = 0; page !== null && n < MAX_PAGES; n++) {
    let body: unknown;
    try {
      const res = await fetcher.get(
        `${API}?username=${encodeURIComponent(username)}&order=latest&page=${page}`,
        { maxBytes: MAX_JSON_BYTES, accept: 'application/json' },
      );
      body = parseJson(res.bytes);
    } catch (error) {
      throw zennApiError(error, `the articles of ${username}`);
    }
    if (!isRecord(body) || !Array.isArray(body.articles)) {
      throw zennApiError(null, 'article list');
    }
    for (const raw of body.articles) {
      const item = listedArticle(raw);
      if (!item) continue;
      if (articles.length >= max) {
        truncated = true;
        break;
      }
      articles.push({
        kind: 'article',
        slug: item.slug,
        title: item.title.slice(0, 200),
        emoji: item.emoji,
        articleType: typeOf(item.article_type),
        topics: [],
        published: true,
        publishedAt: item.published_at ? parseZennDate(item.published_at) : null,
        bodyMd: null,
        originalUrl: articleUrl(item.path, username, item.slug),
        warnings: [],
      });
    }
    if (truncated) break;
    const next = body.next_page;
    page = typeof next === 'number' && Number.isInteger(next) && next > page ? next : null;
  }
  if (articles.length === 0) {
    throw new DomainError('validation', `${username} has no public articles on Zenn`, {
      reason: 'zenn_no_articles',
      hint: GITHUB_HINT,
    });
  }
  return { articles, truncated };
}

/** Body (converted back to Zenn Markdown) and topics of one article. */
export async function fetchArticleBody(
  fetcher: SafeFetcher,
  slug: string,
): Promise<Pick<SourceArticle, 'bodyMd' | 'topics' | 'warnings'> & { title: string | null }> {
  if (!ZENN_SLUG_RE.test(slug)) throw new DomainError('validation', 'invalid Zenn slug');
  let body: unknown;
  try {
    const res = await fetcher.get(`${API}/${slug}`, {
      maxBytes: MAX_JSON_BYTES,
      accept: 'application/json',
    });
    body = parseJson(res.bytes);
  } catch (error) {
    throw zennApiError(error, `the article ${slug}`);
  }
  const article = isRecord(body) ? body.article : null;
  if (!isRecord(article) || typeof article.body_html !== 'string') {
    throw zennApiError(null, `the article ${slug}`);
  }
  // The converter (linkedom + turndown) loads only when an article is converted.
  const { zennHtmlToMarkdown } = await import('../html.ts');
  const converted = zennHtmlToMarkdown(article.body_html);
  const topics = Array.isArray(article.topics)
    ? article.topics.flatMap((t) => (isRecord(t) && typeof t.name === 'string' ? [t.name] : []))
    : [];
  return {
    bodyMd: converted.markdown,
    topics,
    title: str(article.title),
    warnings: converted.warnings,
  };
}
