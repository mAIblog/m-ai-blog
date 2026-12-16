import {
  charLength,
  MAX_SEARCH_PAGE,
  MAX_SEARCH_QUERY_LENGTH,
  MAX_SEARCH_TERMS,
} from '@m-ai-blog/core';
import { allowSearch } from '@m-ai-blog/server';
import { getRequest } from 'waku/router/server';
import { SearchResults } from '../components/site/search-results.tsx';
import { Pager, pageParam } from '../components/site/topic-list.tsx';
import { getServices, requestUrl, serverEnv } from '../lib/site-server.ts';

const MESSAGES = {
  too_long: `検索語が長すぎます。${MAX_SEARCH_QUERY_LENGTH} 文字以内にしてください。`,
  too_many_terms: `検索語が多すぎます。${MAX_SEARCH_TERMS} 語以内にしてください。`,
  page_out_of_range: `表示できるのは ${MAX_SEARCH_PAGE} ページ目までです。検索語を増やして絞り込んでください。`,
  rate_limited: '検索の回数が多すぎます。1 分ほど待ってからもう一度お試しください。',
} as const;

/**
 * Site search (design §4.3): delivered posts whose title or body contains every word. Not
 * indexed by crawlers (robots.txt and noindex) and rate limited per address.
 */
export default async function SearchPage() {
  const services = getServices();
  const url = requestUrl();
  const raw = url.searchParams.get('q') ?? '';
  const page = pageParam(url);
  const site = await services.site.getSite();

  let message: string | null = null;
  let result: Awaited<ReturnType<typeof services.search.search>> | null = null;
  if (raw.trim() !== '') {
    if (page === null) {
      message = MESSAGES.page_out_of_range;
    } else if (charLength(raw) > MAX_SEARCH_QUERY_LENGTH * 2) {
      // Way past the limit: answer without spending the visitor's rate limit.
      message = MESSAGES.too_long;
    } else if (
      !(await allowSearch(
        serverEnv(),
        getRequest().headers.get('cf-connecting-ip')?.trim() || null,
      ))
    ) {
      message = MESSAGES.rate_limited;
    } else {
      result = await services.search.search(raw, { page });
      if (!result.ok && result.reason !== 'empty') message = MESSAGES[result.reason];
    }
  }
  const found = result?.ok ? result : null;
  const shown = (found?.text ?? raw).slice(0, MAX_SEARCH_QUERY_LENGTH * 2);

  return (
    <section className="search">
      <title>
        {shown.trim() ? `「${shown.trim()}」の検索結果 - ${site.name}` : `検索 - ${site.name}`}
      </title>
      <meta name="robots" content="noindex" />
      <div className="page-head">
        <h1 className="page-title">記事を検索</h1>
      </div>
      <form className="search-form" action="/search" method="get" role="search">
        <input
          type="search"
          name="q"
          defaultValue={shown}
          maxLength={MAX_SEARCH_QUERY_LENGTH}
          placeholder="キーワード (スペースで区切ると、すべてを含む記事)"
          aria-label="検索語"
        />
        <button type="submit" className="button primary">
          検索
        </button>
      </form>
      <p className="muted small">
        配信済みの公開記事のタイトルと本文から探します。英字の大文字と小文字は区別しません。
      </p>
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      {found &&
        (found.items.length === 0 ? (
          <p className="muted empty">「{found.text}」に一致する記事は見つかりませんでした。</p>
        ) : (
          <>
            <SearchResults items={found.items} terms={found.terms} />
            <Pager
              base="/search"
              page={found.page}
              hasMore={found.hasMore}
              params={`q=${encodeURIComponent(found.text)}`}
            />
          </>
        ))}
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
