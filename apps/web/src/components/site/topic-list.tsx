import type { SearchHit } from '@m-ai-blog/core';
import { PostList } from './post-list.tsx';

/** Topic chips of a post (Zenn-style `topics`), linking to the topic pages. */
export function TopicLinks({ topics, base }: { topics: string[]; base: string }) {
  if (topics.length === 0) return null;
  return (
    <ul className="post-topics" aria-label="トピック">
      {topics.map((topic) => (
        <li key={topic}>
          <a href={`${base}/topics/${encodeURIComponent(topic)}`}>#{topic}</a>
        </li>
      ))}
    </ul>
  );
}

/** Results of a topic page or a search, with the author when the list spans blogs. */
export function hitItems(hits: SearchHit[], withAuthor: boolean) {
  return hits.map((hit) => ({
    id: hit.postId,
    href: `/@${hit.author.handle}/${encodeURIComponent(hit.slug)}`,
    title: hit.title,
    excerpt: hit.excerpt,
    publishedAt: hit.publishedAt,
    ...(withAuthor && { author: hit.author }),
  }));
}

export function TopicPosts({ hits, withAuthor }: { hits: SearchHit[]; withAuthor: boolean }) {
  return (
    <PostList empty="このトピックの記事はまだありません。" items={hitItems(hits, withAuthor)} />
  );
}

/** Newer / older links for list pages paged with ?page=N. */
export function Pager({
  base,
  page,
  hasMore,
  params = '',
}: {
  base: string;
  page: number;
  hasMore: boolean;
  /** Extra query (already encoded, without ? or &), e.g. `q=...`. */
  params?: string;
}) {
  const href = (n: number) => {
    const query = [params, n > 1 ? `page=${n}` : ''].filter(Boolean).join('&');
    return query ? `${base}?${query}` : base;
  };
  if (page <= 1 && !hasMore) return null;
  return (
    <nav className="pager" aria-label="ページ">
      {page > 1 && <a href={href(page - 1)}>← 前のページ</a>}
      {hasMore && <a href={href(page + 1)}>次のページ →</a>}
    </nav>
  );
}

/** ?page=N of a list page; null when it is not a positive integer. */
export function pageParam(url: URL): number | null {
  const raw = url.searchParams.get('page');
  if (raw === null) return 1;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : null;
}
