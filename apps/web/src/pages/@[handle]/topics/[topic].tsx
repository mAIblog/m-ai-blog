import type { PageProps } from 'waku/router';
import { requestNotFound } from 'waku/router/server';
import { Pager, pageParam, TopicPosts } from '../../../components/site/topic-list.tsx';
import { accentStyle } from '../../../lib/blog-page.ts';
import { getServices, orNull, requestUrl } from '../../../lib/site-server.ts';

/** Delivered posts of one blog with a topic (design §4.3). */
export default async function BlogTopicPage({
  params: { handle, topic },
}: PageProps<'/@[handle]/topics/[topic]'>) {
  const services = getServices();
  const url = requestUrl();
  const page = pageParam(url);
  const result =
    page === null ? null : await orNull(() => services.search.topicPosts(topic, { handle, page }));
  if (!result?.blog || result.items.length === 0) {
    requestNotFound();
    return null;
  }
  const appearance = await orNull(() => services.site.getBlogAppearance(result.blog!.id));
  const blogBase = `/@${result.blog.handle}`;
  const blogTitle = appearance?.title ?? result.blog.title;
  const encoded = encodeURIComponent(result.topic);
  const base = `${blogBase}/topics/${encoded}`;
  const title = `「${result.topic}」の記事 - ${blogTitle}`;
  const canonical = new URL(result.page > 1 ? `${base}?page=${result.page}` : base, url.origin);
  return (
    <section className="topic" style={accentStyle(appearance)}>
      <title>{title}</title>
      <meta property="og:title" content={title} />
      <meta property="og:type" content="website" />
      <meta
        name="description"
        content={`${blogTitle} でトピック「${result.topic}」が付いた記事の一覧です。`}
      />
      <link rel="canonical" href={canonical.toString()} />
      <div className="page-head">
        <p className="page-kicker">
          <a href={blogBase}>{blogTitle}</a> のトピック
        </p>
        <h1 className="page-title">#{result.topic}</h1>
        <p className="page-lead small">
          <a href={`/topics/${encoded}`}>サイト全体の「{result.topic}」の記事を見る</a>
        </p>
      </div>
      <TopicPosts hits={result.items} withAuthor={false} />
      <Pager base={base} page={result.page} hasMore={result.hasMore} />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
