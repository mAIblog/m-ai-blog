import type { PageProps } from 'waku/router';
import { requestNotFound } from 'waku/router/server';
import { Pager, pageParam, TopicPosts } from '../../components/site/topic-list.tsx';
import { getServices, orNull, requestUrl } from '../../lib/site-server.ts';

/** Delivered posts of every blog with a topic (design §4.3). */
export default async function TopicPage({ params: { topic } }: PageProps<'/topics/[topic]'>) {
  const services = getServices();
  const url = requestUrl();
  const page = pageParam(url);
  const result =
    page === null ? null : await orNull(() => services.search.topicPosts(topic, { page }));
  // Unknown topics (no delivered post) and pages past the end are 404, not empty pages.
  if (!result || result.items.length === 0) {
    requestNotFound();
    return null;
  }
  const site = await services.site.getSite();
  const base = `/topics/${encodeURIComponent(result.topic)}`;
  const title = `「${result.topic}」の記事`;
  const canonical = new URL(result.page > 1 ? `${base}?page=${result.page}` : base, url.origin);
  return (
    <section className="topic">
      <title>{`${title} - ${site.name}`}</title>
      <meta property="og:title" content={title} />
      <meta property="og:type" content="website" />
      <meta
        name="description"
        content={`${site.name} でトピック「${result.topic}」が付いた記事の一覧です。`}
      />
      <link rel="canonical" href={canonical.toString()} />
      <div className="page-head">
        <p className="page-kicker">トピック</p>
        <h1 className="page-title">#{result.topic}</h1>
      </div>
      <TopicPosts hits={result.items} withAuthor />
      <Pager base={base} page={result.page} hasMore={result.hasMore} />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
