import type { PageProps } from 'waku/router';
import { requestNotFound } from 'waku/router/server';
import { BlogIcon } from '../../../components/site/blog-icon.tsx';
import { ArticleToc } from '../../../components/site/article-toc.tsx';
import { JsonLd } from '../../../components/site/json-ld.tsx';
import { OgImageMeta } from '../../../components/site/og-image.tsx';
import { accentStyle } from '../../../lib/blog-page.ts';
import { formatDate, isoDate } from '../../../lib/format.ts';
import { atLeast, languageLabel, loadPublicPost, wasUpdated } from '../../../lib/post-page.ts';
import { ReportButton } from '../../../components/site/moderation.tsx';
import { ReactionBar } from '../../../components/site/reaction-bar.tsx';
import { ShareButtons } from '../../../components/site/share-buttons.tsx';
import { ogLocale, postJsonLd, siteRef, SITE_LANGUAGE } from '../../../lib/seo.ts';
import { siteSettings } from '../../../lib/seo-server.ts';
import { TopicLinks } from '../../../components/site/topic-list.tsx';
import { getServices, getViewer, orNull, requestUrl } from '../../../lib/site-server.ts';
import { visibleToc } from '../../../lib/toc.ts';

export default async function PostPage({
  params: { handle, slug },
  query,
}: PageProps<'/@[handle]/[slug]'>) {
  const lang = new URLSearchParams(query).get('lang');
  const loaded = await loadPublicPost(handle, slug, lang);
  if (!loaded) {
    requestNotFound();
    return null;
  }
  const { post, appearance, languages, ogImage, contactOpen } = loaded;
  const [viewer, site] = await Promise.all([getViewer(), siteSettings()]);
  // Emoji reactions (local and from other servers) and boosts; counts only (design §7.7). The
  // viewer's own choices are included, so this is not part of the memoized loadPublicPost.
  const reactions = await orNull(() =>
    getServices().reactions.summary(post.id, viewer?.userId ?? null),
  );
  const current = languages.find((l) => l.current);
  const xDefault = languages.find((l) => l.source);
  const boosts = reactions?.boosts ?? 0;
  const url = requestUrl();
  const base = `/@${post.author.handle}/${post.slug}`;
  const pageUrl = new URL(current?.path ?? base, url.origin).toString();
  // An imported article can name its original (e.g. on Zenn) as the canonical copy.
  const canonical = post.canonicalUrl ?? pageUrl;
  const toc = visibleToc(post.html, post.toc);
  const versions = post.revisionDisplay.history?.length ?? 0;
  const updated = atLeast(post, 'updated') && wasUpdated(post);
  const blogUrl = new URL(`/@${post.author.handle}`, url.origin).toString();
  const blogTitle = appearance?.title ?? post.author.displayName;
  const blogIcon = appearance?.iconUrl ? new URL(appearance.iconUrl, url.origin).toString() : null;
  const writerUrl = post.writer?.handle
    ? new URL(`/@${post.writer.handle}`, url.origin).toString()
    : null;
  const published = isoDate(post.publishedAt);
  // Without a shown update the article counts as unchanged since its publish.
  const modified = updated ? isoDate(post.revisionDisplay.updatedAt) : published;
  const imageUrl = new URL(ogImage ?? site.ogpUrl ?? '/brand/ogp.png', url.origin).toString();

  return (
    <article
      className={toc.length > 0 ? 'post has-toc' : 'post'}
      style={accentStyle(appearance)}
      lang={current?.locale}
    >
      <title>{post.title}</title>
      <meta property="og:title" content={post.title} />
      <meta property="og:type" content="article" />
      {ogImage && <OgImageMeta src={new URL(ogImage, url.origin).toString()} alt={post.title} />}
      <meta property="og:url" content={pageUrl} />
      {post.excerpt && <meta property="og:description" content={post.excerpt} />}
      {post.excerpt && <meta name="description" content={post.excerpt} />}
      {languages
        .filter((l) => !l.current)
        .map((l) => (
          <meta key={l.locale} property="og:locale:alternate" content={ogLocale(l.locale)} />
        ))}
      {published && <meta property="article:published_time" content={published} />}
      {modified && <meta property="article:modified_time" content={modified} />}
      <meta property="article:author" content={writerUrl ?? blogUrl} />
      {post.topics.map((topic) => (
        <meta key={topic} property="article:tag" content={topic} />
      ))}
      <link rel="canonical" href={canonical} />
      {languages.map((l) => (
        <link
          key={l.locale}
          rel="alternate"
          hrefLang={l.locale}
          href={new URL(l.path, url.origin).toString()}
        />
      ))}
      {xDefault && (
        <link
          rel="alternate"
          hrefLang="x-default"
          href={new URL(xDefault.path, url.origin).toString()}
        />
      )}
      <link
        rel="alternate"
        type="application/rss+xml"
        title={appearance?.title ?? post.author.displayName}
        href={`/@${post.author.handle}/feed.xml`}
      />
      <JsonLd
        data={postJsonLd({
          site: siteRef(site, url.origin),
          blog: { title: blogTitle, url: blogUrl },
          url: pageUrl,
          title: post.title,
          description: post.excerpt,
          datePublished: published,
          dateModified: modified,
          authors: [
            post.writer
              ? { name: post.writer.name, url: writerUrl }
              : {
                  name: post.author.displayName,
                  url: blogUrl,
                  kind: post.author.kind,
                  image: blogIcon,
                },
          ],
          publisher:
            post.author.kind === 'org'
              ? { name: post.author.displayName, url: blogUrl, kind: 'org', image: blogIcon }
              : null,
          imageUrl,
          locale: current?.locale ?? SITE_LANGUAGE,
          topics: post.topics,
          // Translations link to each other: the original lists its translations, a translation
          // names its original. Same URLs as the hreflang alternates.
          translationOf:
            current && !current.source && xDefault
              ? { url: new URL(xDefault.path, url.origin).toString(), locale: xDefault.locale }
              : null,
          translations: current?.source
            ? languages
                .filter((l) => !l.current)
                .map((l) => ({ url: new URL(l.path, url.origin).toString(), locale: l.locale }))
            : [],
        })}
      />

      {appearance?.headerImageUrl && (
        <a className="post-cover" href={`/@${post.author.handle}`} tabIndex={-1} aria-hidden="true">
          <img src={appearance.headerImageUrl} alt="" />
        </a>
      )}
      <header className="post-head">
        <p className="post-blog">
          <BlogIcon appearance={appearance} className="post-blog-icon" />
          <a href={`/@${post.author.handle}`}>
            {appearance?.title ?? post.author.displayName}
          </a>{' '}
          <a
            className="feed-link"
            href={`/@${post.author.handle}/feed.xml`}
            title="このブログの RSS"
          >
            RSS
          </a>
        </p>
        {post.emoji && (
          <p
            className="post-emoji"
            aria-hidden="true"
            data-article-type={post.articleType ?? undefined}
          >
            {post.emoji}
          </p>
        )}
        <h1 className="post-title">{post.title}</h1>
        {languages.length > 1 && (
          <nav className="post-langs" aria-label="ほかの言語">
            {languages.map((l) =>
              l.current ? (
                <span key={l.locale} aria-current="page" lang={l.locale}>
                  {languageLabel(l.locale)}
                </span>
              ) : (
                <a key={l.locale} href={l.path} hrefLang={l.locale} lang={l.locale}>
                  {languageLabel(l.locale)}
                </a>
              ),
            )}
          </nav>
        )}
        <p className="post-meta">
          <a href={`/@${post.author.handle}`}>{post.author.displayName}</a>
          {post.writer && (
            <span>
              執筆{' '}
              {post.writer.handle ? (
                <a href={`/@${post.writer.handle}`}>{post.writer.name}</a>
              ) : (
                post.writer.name
              )}
            </span>
          )}
          {post.publishedAt && (
            <span>
              公開 <time dateTime={isoDate(post.publishedAt)}>{formatDate(post.publishedAt)}</time>
            </span>
          )}
          {updated && (
            <span>
              最終更新{' '}
              <time dateTime={isoDate(post.revisionDisplay.updatedAt)}>
                {formatDate(post.revisionDisplay.updatedAt)}
              </time>
            </span>
          )}
          {atLeast(post, 'history') && versions > 1 && (
            <a href={`${base}/revisions`}>更新履歴 ({versions} リビジョン)</a>
          )}
        </p>
        <TopicLinks topics={post.topics} base={`/@${post.author.handle}`} />
        {post.canonicalUrl && (
          <p className="post-origin">
            この記事の元の掲載先:{' '}
            <a href={post.canonicalUrl} rel="noopener noreferrer">
              {new URL(post.canonicalUrl).host}
            </a>
          </p>
        )}
      </header>

      <div className={toc.length > 0 ? 'post-layout has-toc' : 'post-layout'}>
        {toc.length > 0 && <ArticleToc items={toc} />}
        <div className="md-body" dangerouslySetInnerHTML={{ __html: post.html }} />
      </div>

      <footer className="post-foot">
        <ShareButtons url={pageUrl} title={post.title} label="この記事をシェア" />
        {reactions?.enabled && (
          <ReactionBar
            postId={post.id}
            initial={reactions}
            signedIn={viewer !== null}
            returnTo={url.pathname}
          />
        )}
        {boosts > 0 && (
          <p className="post-reactions" aria-label="ほかのサーバーからの反応">
            <span>ブースト {boosts}</span>
          </p>
        )}
        {atLeast(post, 'history') && versions > 1 && (
          <a href={`${base}/revisions`}>この記事の更新履歴を見る</a>
        )}
      </footer>

      {contactOpen && (
        <p className="post-contact small">
          <a href={`/@${post.author.handle}/contact`}>このブログの著者に問い合わせる</a>
        </p>
      )}

      <aside className="post-report small" aria-label="通報">
        <ReportButton
          target={{ type: 'post', postId: post.id }}
          subject="この記事"
          signedIn={viewer !== null}
          returnTo={url.pathname}
        />
      </aside>
    </article>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
