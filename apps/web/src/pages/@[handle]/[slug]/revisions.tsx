import type { PageProps } from 'waku/router';
import { requestNotFound } from 'waku/router/server';
import { DiffPicker } from '../../../components/site/diff-picker.tsx';
import { accentStyle } from '../../../lib/blog-page.ts';
import { formatDateTime, isoDate } from '../../../lib/format.ts';
import { atLeast, loadPublicPost } from '../../../lib/post-page.ts';

export default async function RevisionsPage({
  params: { handle, slug },
}: PageProps<'/@[handle]/[slug]/revisions'>) {
  const loaded = await loadPublicPost(handle, slug);
  if (!loaded || !atLeast(loaded.post, 'history')) {
    requestNotFound();
    return null;
  }
  const { post, appearance } = loaded;
  const base = `/@${post.author.handle}/${post.slug}`;
  const history = [...(post.revisionDisplay.history ?? [])].reverse();
  const canDiff = atLeast(post, 'diff');

  return (
    <section className="revisions" style={accentStyle(appearance)}>
      <title>{`更新履歴: ${post.title}`}</title>
      <meta name="robots" content="noindex" />
      <p className="post-blog">
        <a href={base}>← {post.title}</a>
      </p>
      <h1 className="page-title">更新履歴</h1>
      {canDiff && (
        <DiffPicker basePath={base} versions={history.map((v) => v.version).toReversed()} />
      )}
      <ol className="revision-list">
        {history.map((v) => (
          <li key={v.revisionId} className="revision-item">
            <div className="revision-head">
              <span className="revision-version">リビジョン {v.version}</span>
              {v.changeKind && (
                <span className={`badge badge-${v.changeKind}`}>
                  {v.changeKind === 'major' ? '大きな更新' : '小さな修正'}
                </span>
              )}
              <time dateTime={isoDate(v.publishedAt)}>{formatDateTime(v.publishedAt)}</time>
            </div>
            {v.title !== post.title && <p className="revision-title">「{v.title}」</p>}
            {v.changeNote && <p className="revision-note">{v.changeNote}</p>}
            <p className="revision-meta">
              {v.editor &&
                (v.editor.kind === 'human' ? (
                  <span>
                    編集:{' '}
                    {v.editor.handle ? (
                      <a href={`/@${v.editor.handle}`}>{v.editor.name}</a>
                    ) : (
                      v.editor.name
                    )}
                  </span>
                ) : (
                  <span>編集: AI エージェント</span>
                ))}
              {v.aiInvolved && <span className="badge badge-ai">AI 関与あり</span>}
              {canDiff && v.version > 1 && (
                <a href={`${base}/diff/${v.version - 1}..${v.version}`}>前のリビジョンとの差分</a>
              )}
            </p>
          </li>
        ))}
      </ol>
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
