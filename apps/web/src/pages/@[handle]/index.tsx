import type { PageProps } from 'waku/router';
import { requestNotFound } from 'waku/router/server';
import { blogOgImage } from '@m-ai-blog/server';
import { BlogIcon } from '../../components/site/blog-icon.tsx';
import { FollowButton } from '../../components/site/follow-button.tsx';
import { JsonLd } from '../../components/site/json-ld.tsx';
import { OgImageMeta } from '../../components/site/og-image.tsx';
import { PostList } from '../../components/site/post-list.tsx';
import { accentStyle, pageFromUrl, PAGE_SIZE_DEFAULT } from '../../lib/blog-page.ts';
import { isoDate } from '../../lib/format.ts';
import { blogJsonLd, siteRef } from '../../lib/seo.ts';
import { siteSettings } from '../../lib/seo-server.ts';
import { getServices, getViewer, orNull, requestUrl, serverEnv } from '../../lib/site-server.ts';

export default async function BlogPage({ params: { handle } }: PageProps<'/@[handle]'>) {
  const services = getServices();
  const url = requestUrl();
  const { page, limit, offset } = pageFromUrl(url);
  const profile = await orNull(() => services.public.getProfile(handle, { limit, offset }));
  if (!profile) {
    requestNotFound();
    return null;
  }
  const [appearance, viewer, site, ogImage] = await Promise.all([
    orNull(() => services.site.getBlogAppearance(profile.blog.id)),
    getViewer(),
    siteSettings(),
    blogOgImage(services, serverEnv(), profile.blog.id).catch((error: unknown) => {
      console.error('blog og:image failed', error);
      return null;
    }),
  ]);
  const { federation } = services.context;
  const [followState, ownActor, syndicated, contactOpen] = await Promise.all([
    services.follows.followState(viewer?.userId ?? null, profile.blog.id),
    viewer ? services.context.repo.findActorByUserId(viewer.userId) : null,
    // Remote articles the org lists (design §7.1); shown on the first page.
    federation && profile.actor.kind === 'org' && page === 1
      ? orNull(async () => {
          const blog = await services.context.repo.getBlog(profile.blog.id);
          return blog ? federation.listSyndicatedArticles(blog.actorId, { limit: 50 }) : [];
        })
      : null,
    services.contact.isOpen({ kind: 'blog', blogId: profile.blog.id }),
  ]);
  // Nobody follows their own blog: show the follower count only.
  const ownBlog = ownActor?.handle === profile.actor.handle;
  const base = `/@${profile.actor.handle}`;
  const title = appearance?.title ?? profile.blog.title;
  const description = profile.blog.description ?? profile.actor.summary;
  const blogUrl = new URL(base, url.origin).toString();
  // Each page of the list is its own page for search engines (not a copy of the first).
  const pageUrl = page === 1 ? blogUrl : `${blogUrl}?page=${page}`;
  const imageUrl = ogImage ?? appearance?.iconUrl;

  return (
    <section className="blog" style={accentStyle(appearance)}>
      <title>{title}</title>
      <meta property="og:title" content={title} />
      <meta property="og:type" content="website" />
      {description && <meta property="og:description" content={description} />}
      {description && <meta name="description" content={description} />}
      {ogImage && <OgImageMeta src={new URL(ogImage, url.origin).toString()} alt={title} />}
      <link rel="alternate" type="application/rss+xml" title={title} href={`${base}/feed.xml`} />
      <meta property="og:url" content={pageUrl} />
      <link rel="canonical" href={pageUrl} />
      <JsonLd
        data={blogJsonLd({
          site: siteRef(site, url.origin),
          title,
          url: blogUrl,
          description,
          owner: {
            name: profile.actor.displayName,
            url: blogUrl,
            kind: profile.actor.kind,
            image: appearance?.iconUrl ? new URL(appearance.iconUrl, url.origin).toString() : null,
          },
          imageUrl: imageUrl ? new URL(imageUrl, url.origin).toString() : null,
          posts: profile.posts.map((p) => ({
            title: p.title,
            url: `${blogUrl}/${encodeURIComponent(p.slug)}`,
            publishedAt: isoDate(p.publishedAt),
          })),
        })}
      />

      {appearance?.headerImageUrl && (
        <div className="blog-cover">
          <img src={appearance.headerImageUrl} alt="" />
        </div>
      )}
      <header className="blog-head">
        <BlogIcon appearance={appearance} className="blog-icon" />
        <div>
          <h1 className="page-title">{title}</h1>
          <p className="blog-owner">
            {profile.actor.displayName}{' '}
            <span className="muted">
              @{profile.actor.handle}
              {services.follows.federationEnabled && `@${url.host}`}
            </span>
          </p>
          {description && <p className="page-lead">{description}</p>}
          {contactOpen && (
            <p className="blog-contact small">
              <a href={`${base}/contact`}>このブログの著者に問い合わせる</a>
            </p>
          )}
          {ownBlog ? (
            <p className="follow">
              <a className="follow-count muted small" href="/me">
                フォロワー {followState.followerCount}
              </a>
            </p>
          ) : (
            <FollowButton
              blogId={profile.blog.id}
              returnTo={base}
              signedIn={viewer !== null}
              following={followState.following}
              followId={followState.followId}
              followerCount={followState.followerCount}
            />
          )}
        </div>
        <a className="feed-link" href={`${base}/feed.xml`}>
          RSS
        </a>
      </header>

      <PostList
        empty="まだ公開された記事はありません。"
        items={profile.posts.map((p) => ({
          id: p.id,
          href: `${base}/${p.slug}`,
          title: p.title,
          excerpt: p.excerpt,
          publishedAt: p.publishedAt,
        }))}
      />
      {syndicated && syndicated.length > 0 && (
        <section className="syndicated" aria-labelledby="syndicated-title">
          <h2 id="syndicated-title" className="section-title">
            ほかのサーバーから掲載
          </h2>
          <PostList
            empty=""
            items={syndicated.map((article) => ({
              id: article.id,
              href: `${base}/remote/${article.id}`,
              title: article.title ?? '(無題)',
              excerpt: article.summary,
              publishedAt: article.publishedAt,
              remoteAuthor: {
                name: article.author.name,
                address: article.author.handle
                  ? `@${article.author.handle}@${article.author.host}`
                  : article.author.host,
                url: article.author.url,
              },
            }))}
          />
        </section>
      )}
      <nav className="pager" aria-label="ページ">
        {page > 1 && <a href={page === 2 ? base : `${base}?page=${page - 1}`}>← 新しい記事</a>}
        {profile.posts.length === PAGE_SIZE_DEFAULT && (
          <a href={`${base}?page=${page + 1}`}>古い記事 →</a>
        )}
      </nav>
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
