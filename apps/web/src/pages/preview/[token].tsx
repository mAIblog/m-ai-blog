import type { PageProps } from 'waku/router';
import { isDomainError, tocEnabled } from '@m-ai-blog/core';
import { requestNotFound } from 'waku/router/server';
import { ArticleToc } from '../../components/site/article-toc.tsx';
import { formatDate } from '../../lib/format.ts';
import { getServices } from '../../lib/site-server.ts';
import { visibleToc } from '../../lib/toc.ts';

async function load(token: string) {
  try {
    return { preview: await getServices().previews.resolve(token), expired: false };
  } catch (error) {
    if (isDomainError(error) && error.code === 'gone') return { preview: null, expired: true };
    if (isDomainError(error) && (error.code === 'not_found' || error.code === 'forbidden')) {
      return { preview: null, expired: false };
    }
    throw error;
  }
}

/** Signed, expiring preview of an unpublished revision; no login needed. */
export default async function PreviewPage({ params: { token } }: PageProps<'/preview/[token]'>) {
  const { preview, expired } = await load(token);
  if (!preview) {
    if (!expired) {
      requestNotFound();
      return null;
    }
    return (
      <section className="post">
        <meta name="robots" content="noindex, nofollow" />
        <title>プレビューの期限切れ</title>
        <h1>このプレビューは期限が切れています</h1>
        <p>記事の作者に新しいプレビュー URL を発行してもらってください。</p>
      </section>
    );
  }
  const { revision, actor, blog, html, expiresAt } = preview;
  const toc = visibleToc(html, tocEnabled(revision.frontmatterJson));
  return (
    <article className={toc.length > 0 ? 'post has-toc' : 'post'}>
      <meta name="robots" content="noindex, nofollow" />
      <title>{`[プレビュー] ${revision.title}`}</title>
      <p className="preview-banner" role="note">
        未公開のプレビューです (r{revision.number})。内容は公開時に変わることがあります。
        {formatDate(expiresAt)} まで有効。
      </p>
      <header className="post-head">
        <p className="post-blog">{blog.title}</p>
        <h1 className="post-title">{revision.title}</h1>
        <p className="post-meta">
          <span>{actor.displayName}</span>
          {(revision.authorKind === 'agent' || revision.agentClientId) && (
            <span>AI エージェントが関与</span>
          )}
        </p>
      </header>
      <div className={toc.length > 0 ? 'post-layout has-toc' : 'post-layout'}>
        {toc.length > 0 && <ArticleToc items={toc} />}
        <div className="md-body" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </article>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
