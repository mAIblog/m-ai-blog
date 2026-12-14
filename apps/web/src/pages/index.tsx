import { PostList } from '../components/site/post-list.tsx';
import { getServices } from '../lib/site-server.ts';

export default async function HomePage() {
  const services = getServices();
  const [site, entries] = await Promise.all([
    services.site.getSite(),
    services.site.latestPosts(30),
  ]);
  return (
    <section className="home">
      <title>{site.name}</title>
      <meta property="og:title" content={site.name} />
      <meta property="og:type" content="website" />
      <div className="page-head">
        <h1 className="page-title">新着記事</h1>
        {site.tagline && <p className="page-lead">{site.tagline}</p>}
      </div>
      <PostList
        empty="まだ公開された記事はありません。"
        items={entries.map((e) => ({
          id: e.id,
          href: `/@${e.author.handle}/${e.slug}`,
          title: e.title,
          excerpt: e.excerpt,
          publishedAt: e.publishedAt,
          author: e.author,
        }))}
      />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
