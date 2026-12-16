import type { PageProps } from 'waku/router';
import { requestNotFound } from 'waku/router/server';
import { accentStyle } from '../../../../lib/blog-page.ts';
import { atLeast, loadPublicPost } from '../../../../lib/post-page.ts';
import { getServices, orNull } from '../../../../lib/site-server.ts';

interface Change {
  value: string;
  added?: boolean;
  removed?: boolean;
}

const lines = (change: Change): string[] => {
  const parts = change.value.split('\n');
  if (parts.at(-1) === '') parts.pop();
  return parts;
};

export default async function DiffPage({
  params: { handle, slug, range },
}: PageProps<'/@[handle]/[slug]/diff/[range]'>) {
  const match = /^(\d{1,6})\.\.(\d{1,6})$/.exec(range);
  const loaded = match ? await loadPublicPost(handle, slug) : null;
  if (!match || !loaded || !atLeast(loaded.post, 'diff')) {
    requestNotFound();
    return null;
  }
  const { post, appearance } = loaded;
  const from = Number(match[1]);
  const to = Number(match[2]);
  const diff = await orNull(() => getServices().revisions.diff(null, post.id, { from, to }));
  if (!diff) {
    requestNotFound();
    return null;
  }
  const base = `/@${post.author.handle}/${post.slug}`;
  const titleChanged = diff.title.some((c) => c.added || c.removed);

  return (
    <section className="diff-page" style={accentStyle(appearance)}>
      <title>{`差分 リビジョン ${from} → ${to}: ${post.title}`}</title>
      <meta name="robots" content="noindex" />
      <p className="post-blog">
        <a href={base}>← {post.title}</a> / <a href={`${base}/revisions`}>更新履歴</a>
      </p>
      <h1 className="page-title">
        リビジョン {from} → {to}
      </h1>
      {titleChanged && (
        <p className="diff-title">
          タイトル:{' '}
          {diff.title.map((c, i) => (
            <span key={i} className={c.added ? 'diff-add' : c.removed ? 'diff-del' : undefined}>
              {c.value}
            </span>
          ))}
        </p>
      )}
      <div className="diff-body" aria-label="本文の差分">
        {diff.body.flatMap((change, i) =>
          lines(change).map((line, j) => (
            <div
              key={`${i}-${j}`}
              className={
                change.added
                  ? 'diff-line diff-add'
                  : change.removed
                    ? 'diff-line diff-del'
                    : 'diff-line'
              }
            >
              <span className="diff-sign" aria-hidden="true">
                {change.added ? '+' : change.removed ? '−' : ' '}
              </span>
              <span className="diff-text">{line || ' '}</span>
            </div>
          )),
        )}
      </div>
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
