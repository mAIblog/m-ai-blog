'use client';

import { useState } from 'react';
import { Link } from 'waku';
import { api } from './api.ts';
import {
  actorAddress,
  actorName,
  ap,
  federationError,
  GRANT_STATE_LABELS,
  OPERATION_LABELS,
  PLACEMENT_LABELS,
  type RemoteGrantJson,
  type SubmissionJson,
} from './federation-api.ts';
import { formatDateTime } from './format.ts';
import { useResource } from './hooks.ts';
import type { MyBlogJson } from './types.ts';
import { ErrorText } from './ui.tsx';

const MANAGE_ROLES = new Set(['owner', 'admin']);
const at = (ms: number) => formatDateTime(new Date(ms).toISOString());

interface Submissions {
  submissions: SubmissionJson[];
  canDecide: boolean;
}

/** The org's side of cross-server publishing: offered articles and received edit grants. */
export function FederationPanel({ blogId }: { blogId: string }) {
  const mine = useResource('my-blogs', () => api<{ blogs: MyBlogJson[] }>('/api/blogs'));
  const submissions = useResource(`submissions:${blogId}`, () =>
    ap<Submissions>(`/blogs/${encodeURIComponent(blogId)}/submissions`),
  );
  const grants = useResource(`remote-grants:${blogId}`, () =>
    ap<{ grants: RemoteGrantJson[] }>(`/remote-grants?blogId=${encodeURIComponent(blogId)}`),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const entry = mine.data?.blogs.find((b) => b.blog.id === blogId);
  if (mine.data && !entry) return <p className="dash-error">このブログにはアクセスできません。</p>;
  if (!entry) return <p className="dash-muted">読み込み中…</p>;
  const handle = entry.actor.handle;

  const run = async (action: () => Promise<unknown>, reload: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await reload();
    } catch (e) {
      setError(federationError(e));
    } finally {
      setBusy(false);
    }
  };

  const rows = submissions.data?.submissions ?? [];
  const pending = rows.filter((s) => s.status === 'pending');
  const listed = rows.filter((s) => s.status === 'accepted');
  const canDecide = submissions.data?.canDecide ?? false;
  const received = grants.data?.grants ?? [];

  const Row = ({ submission }: { submission: SubmissionJson }) => (
    <li>
      <div>
        <a
          className="dash-title-link"
          href={
            submission.status === 'accepted'
              ? `/@${handle}/remote/${submission.id}`
              : (submission.url ?? submission.objectUri)
          }
          rel="noopener noreferrer"
        >
          {submission.title || '(無題)'}
        </a>
        <span className="dash-small dash-muted">
          {actorName(submission.author)} {actorAddress(submission.author)} ・{' '}
          {submission.status === 'accepted' && submission.decidedAt
            ? `掲載 ${at(submission.decidedAt)}`
            : `申請 ${at(submission.createdAt)}`}
        </span>
        {submission.summary && <span className="dash-small">{submission.summary}</span>}
      </div>
      <div className="dash-actions">
        <span className="dash-badge" data-state={submission.status}>
          {PLACEMENT_LABELS[submission.status]}
        </span>
        <a
          className="dash-small"
          href={submission.url ?? submission.objectUri}
          rel="noopener noreferrer"
        >
          元の記事
        </a>
        {canDecide && submission.status === 'pending' && (
          <>
            <button
              type="button"
              className="dash-primary"
              disabled={busy}
              onClick={() =>
                void run(
                  () => ap(`/submissions/${submission.id}/accept`, { method: 'POST' }),
                  submissions.reload,
                )
              }
            >
              掲載する
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(
                  () => ap(`/submissions/${submission.id}/reject`, { method: 'POST' }),
                  submissions.reload,
                )
              }
            >
              見送る
            </button>
          </>
        )}
        {canDecide && submission.status === 'accepted' && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!window.confirm('この記事の掲載を取り下げますか?')) return;
              void run(
                () => ap(`/submissions/${submission.id}`, { method: 'DELETE' }),
                submissions.reload,
              );
            }}
          >
            掲載を取り下げる
          </button>
        )}
      </div>
    </li>
  );

  return (
    <>
      <div className="dash-form" style={{ gap: '0.25rem' }}>
        <Link to={`/dashboard/blogs/${blogId}`} className="dash-small">
          ← {entry.blog.title}
        </Link>
        <h1>ほかのサーバーとの連携</h1>
        <span className="dash-muted dash-small">
          @{handle} に届いた掲載の申請と、ほかのサーバーの記事の編集委任。
        </span>
      </div>
      <ErrorText error={error} />

      <section className="dash-panel">
        <h2>掲載の申請 {pending.length > 0 && `(${pending.length})`}</h2>
        <p className="dash-muted dash-small">
          ほかのサーバーの著者から届いた申請です。掲載すると Org
          のページに表示され、フォロワーに配信されます。記事の正本は著者のサーバーにあり、更新・削除はこちらにも反映されます。
          {!canDecide && ' 掲載を決められるのは編集者以上です。'}
        </p>
        <ErrorText error={submissions.error && '申請を読み込めませんでした。'} />
        {pending.length === 0 ? (
          <p className="dash-muted dash-small">承認待ちの申請はありません。</p>
        ) : (
          <ul className="dash-list">
            {pending.map((s) => (
              <Row key={s.id} submission={s} />
            ))}
          </ul>
        )}
      </section>

      <section className="dash-panel">
        <h2>掲載中の記事 {listed.length > 0 && `(${listed.length})`}</h2>
        {listed.length === 0 ? (
          <p className="dash-muted dash-small">掲載中のリモート記事はありません。</p>
        ) : (
          <ul className="dash-list">
            {listed.map((s) => (
              <Row key={s.id} submission={s} />
            ))}
          </ul>
        )}
      </section>

      <section className="dash-panel">
        <h2>編集を任された記事</h2>
        <p className="dash-muted dash-small">
          ほかのサーバーの著者が、この Org
          に編集を任せた記事です。編集はあなた自身の名前で相手のサーバーに記録されます。
        </p>
        <ErrorText error={grants.error && '委任を読み込めませんでした。'} />
        {received.length === 0 ? (
          <p className="dash-muted dash-small">委任された記事はありません。</p>
        ) : (
          <ul className="dash-list">
            {received.map((grant) => (
              <li key={grant.id}>
                <div>
                  {grant.state === 'active' ? (
                    <Link to={`/dashboard/remote/${grant.id}`} className="dash-title-link">
                      {grant.title || '(無題)'}
                    </Link>
                  ) : (
                    <span className="dash-title-link">{grant.title || '(無題)'}</span>
                  )}
                  <span className="dash-small dash-muted">
                    {new URL(grant.grantorUri).host} ・{' '}
                    {grant.operations.map((o) => OPERATION_LABELS[o]).join('・')} ・ 期限{' '}
                    {at(grant.expiresAt)}
                  </span>
                </div>
                <div className="dash-actions">
                  <span className="dash-badge" data-state={grant.state}>
                    {GRANT_STATE_LABELS[grant.state]}
                  </span>
                  {grant.postUrl && (
                    <a className="dash-small" href={grant.postUrl} rel="noopener noreferrer">
                      元の記事
                    </a>
                  )}
                  {grant.state === 'active' && MANAGE_ROLES.has(entry.role) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm('この委任を返上しますか? 元に戻せません。')) return;
                        void run(
                          () => ap(`/remote-grants/${grant.id}`, { method: 'DELETE' }),
                          grants.reload,
                        );
                      }}
                    >
                      返上する
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
