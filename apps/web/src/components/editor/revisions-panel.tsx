'use client';

import { useState } from 'react';
import { api, errorMessage } from './api.ts';
import { DiffView, TitleDiff } from './diff-view.tsx';
import { formatDateTime } from './format.ts';
import { useResource } from './hooks.ts';
import { loadPostData, type PostData } from './post-data.ts';
import { PostNav } from './post-nav.tsx';
import type { PostWithRevisionJson, RevisionJson } from './types.ts';
import { AuthorKindBadge, ErrorText } from './ui.tsx';

interface RevisionsData extends PostData {
  revisions: RevisionJson[];
}

async function loadRevisions(postId: string): Promise<RevisionsData> {
  const [data, list] = await Promise.all([
    loadPostData(postId),
    api<{ revisions: RevisionJson[] }>(
      `/api/posts/${encodeURIComponent(postId)}/revisions?scope=all`,
    ),
  ]);
  return { ...data, revisions: list.revisions };
}

function RevisionsBody({
  data,
  reload,
  message,
  setMessage,
}: {
  data: RevisionsData;
  reload: () => Promise<void>;
  message: string | null;
  setMessage: (message: string | null) => void;
}) {
  const { post, revisions } = data;
  const sorted = revisions.toSorted((a, b) => b.number - a.number);
  const [toId, setToId] = useState(sorted[0]?.id ?? '');
  const [fromId, setFromId] = useState(sorted[1]?.id ?? sorted[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const from = revisions.find((r) => r.id === fromId);
  const to = revisions.find((r) => r.id === toId);

  const restore = async (revision: RevisionJson) => {
    const warning =
      post.status === 'awaiting_approval' || post.status === 'scheduled'
        ? '\n承認待ち・予約中の記事は下書きに戻り、承認は無効になります。'
        : '';
    if (
      !window.confirm(`r${revision.number} の内容を新しいリビジョンとして復元しますか?${warning}`)
    ) {
      return;
    }
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const result = await api<PostWithRevisionJson & { created: boolean }>(
        `/api/posts/${post.id}`,
        {
          method: 'PATCH',
          json: {
            baseRevisionId: post.headRevisionId,
            title: revision.title,
            bodyMd: revision.bodyMd,
            frontmatter: revision.frontmatterJson ?? null,
          },
        },
      );
      setMessage(
        result.created
          ? `r${revision.number} を r${result.revision.number} として復元しました。`
          : '最新リビジョンと同じ内容のため、新しいリビジョンは作られませんでした。',
      );
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <PostNav post={post} current="revisions" handle={data.actor.handle} />
      <p className="dash-small dash-muted">
        下書きを含むすべてのリビジョンです (メンバーのみ表示)。比較する 2
        つのリビジョンを選ぶと差分を表示します。
      </p>
      <div className="diff" style={{ fontFamily: 'inherit', fontSize: 'inherit' }}>
        <table className="dash-table">
          <thead>
            <tr>
              <th>比較元</th>
              <th>比較先</th>
              <th>リビジョン</th>
              <th>タイトル / 変更メモ</th>
              <th>作成者</th>
              <th>作成日時</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => {
              const isHead = r.id === post.headRevisionId;
              const isPublished = r.id === post.publishedRevisionId;
              return (
                <tr key={r.id} data-head={isHead}>
                  <td>
                    <input
                      type="radio"
                      name="from"
                      aria-label={`r${r.number} を比較元にする`}
                      checked={fromId === r.id}
                      onChange={() => setFromId(r.id)}
                    />
                  </td>
                  <td>
                    <input
                      type="radio"
                      name="to"
                      aria-label={`r${r.number} を比較先にする`}
                      checked={toId === r.id}
                      onChange={() => setToId(r.id)}
                    />
                  </td>
                  <td>
                    r{r.number}
                    <div className="dash-row">
                      {isHead && <span className="dash-badge">最新</span>}
                      {isPublished && (
                        <span className="dash-badge" data-status="published">
                          公開中
                        </span>
                      )}
                      {!isPublished && r.publishedAt && (
                        <span className="dash-badge">過去に公開</span>
                      )}
                    </div>
                  </td>
                  <td>
                    {r.title}
                    {r.changeNote && (
                      <div className="dash-small dash-muted">
                        {r.changeKind ? `[${r.changeKind}] ` : ''}
                        {r.changeNote}
                      </div>
                    )}
                  </td>
                  <td>
                    <AuthorKindBadge kind={r.authorKind} clientId={r.agentClientId} />
                    {r.authorActorUri && (
                      <div className="dash-small dash-muted">
                        委任:{' '}
                        <a href={r.authorActorUri} rel="noopener noreferrer nofollow">
                          {new URL(r.authorActorUri).host}
                        </a>
                      </div>
                    )}
                  </td>
                  <td className="dash-small">{formatDateTime(r.createdAt)}</td>
                  <td>
                    {!isHead && (
                      <button type="button" disabled={pending} onClick={() => void restore(r)}>
                        このリビジョンから復元
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {message && <p className="dash-small">{message}</p>}
      <ErrorText error={error} />

      {from && to && from.id !== to.id ? (
        <section className="dash-form">
          <h3>
            r{from.number} → r{to.number} の差分
          </h3>
          <TitleDiff before={from.title} after={to.title} />
          <DiffView
            before={from.bodyMd}
            after={to.bodyMd}
            beforeLabel={`r${from.number}`}
            afterLabel={`r${to.number}`}
          />
        </section>
      ) : (
        <p className="dash-muted dash-small">異なる 2 つのリビジョンを選んでください。</p>
      )}
    </>
  );
}

export function RevisionsPanel({ postId }: { postId: string }) {
  const data = useResource(`revisions:${postId}`, () => loadRevisions(postId));
  const [message, setMessage] = useState<string | null>(null);
  if (!data.data) {
    return data.error ? (
      <ErrorText error={data.error} />
    ) : (
      <p className="dash-muted">読み込み中…</p>
    );
  }
  return (
    <div className="dash-form">
      <RevisionsBody
        key={data.data.post.headRevisionId ?? ''}
        data={data.data}
        reload={data.reload}
        message={message}
        setMessage={setMessage}
      />
    </div>
  );
}
