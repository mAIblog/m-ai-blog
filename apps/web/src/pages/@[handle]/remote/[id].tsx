import type { PageProps } from 'waku/router';
import { sanitizeHtml } from '@m-ai-blog/markdown';
import { requestNotFound } from 'waku/router/server';
import { accentStyle } from '../../../lib/blog-page.ts';
import { formatDate, isoDate } from '../../../lib/format.ts';
import { getServices, orNull } from '../../../lib/site-server.ts';

// A remote article an org lists (design §7.1). The original on the author's server is the
// canonical page; this copy follows its updates and disappears with it.
export default async function SyndicatedArticlePage({
  params: { handle, id },
}: PageProps<'/@[handle]/remote/[id]'>) {
  const services = getServices();
  const { federation } = services.context;
  const profile = await orNull(() => services.public.getProfile(handle, { limit: 1, offset: 0 }));
  const blog = profile ? await services.context.repo.getBlog(profile.blog.id) : null;
  const article =
    blog && federation
      ? await orNull(() => federation.getSyndicatedArticle(blog.actorId, id))
      : null;
  if (!profile || !article) {
    requestNotFound();
    return null;
  }
  const appearance = await orNull(() => services.site.getBlogAppearance(profile.blog.id));
  const orgTitle = appearance?.title ?? profile.blog.title;
  const title = article.title ?? '(無題)';
  // Remote HTML was sanitized when it arrived; sanitize again right before output.
  const html = article.contentHtml ? sanitizeHtml(article.contentHtml).html : '';
  const updated =
    article.updatedAt &&
    article.publishedAt &&
    article.updatedAt.getTime() - article.publishedAt.getTime() > 60_000;

  return (
    <article className="post" style={accentStyle(appearance)}>
      <title>{title}</title>
      <meta property="og:title" content={title} />
      <meta property="og:type" content="article" />
      <meta property="og:url" content={article.url} />
      {article.summary && <meta name="description" content={article.summary} />}
      <link rel="canonical" href={article.url} />

      <header className="post-head">
        <p className="post-blog">
          <a href={`/@${profile.actor.handle}`}>{orgTitle}</a>
        </p>
        <h1 className="post-title">{title}</h1>
        <p className="post-meta">
          <a href={article.author.url} rel="noopener noreferrer">
            {article.author.name}
          </a>
          {article.author.handle && (
            <span>
              @{article.author.handle}@{article.author.host}
            </span>
          )}
          {article.publishedAt && (
            <span>
              公開{' '}
              <time dateTime={isoDate(article.publishedAt)}>{formatDate(article.publishedAt)}</time>
            </span>
          )}
          {updated && (
            <span>
              最終更新{' '}
              <time dateTime={isoDate(article.updatedAt)}>{formatDate(article.updatedAt)}</time>
            </span>
          )}
        </p>
        <p className="syndicated-note">
          この記事は {article.author.host} で書かれ、{orgTitle} が掲載しています。{' '}
          <a href={article.url} rel="noopener noreferrer">
            元の記事を読む
          </a>
        </p>
      </header>

      <div className="post-layout">
        <div className="md-body" dangerouslySetInnerHTML={{ __html: html }} />
      </div>

      <footer className="post-foot">
        <a href={article.url} rel="noopener noreferrer">
          {article.author.host} の元の記事
        </a>
      </footer>
    </article>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
