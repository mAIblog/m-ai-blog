'use client';

import { useState, type FormEvent } from 'react';
import {
  actorAddress,
  actorName,
  ap,
  federationError,
  GRANT_STATE_LABELS,
  OPERATION_LABELS,
  PLACEMENT_LABELS,
  type GrantOperation,
  type SyndicationOverview,
} from './federation-api.ts';
import { formatDateTime } from './format.ts';
import { useResource } from './hooks.ts';
import { APPROVER_ROLES, usePostData } from './post-data.ts';
import { PostNav } from './post-nav.tsx';
import { ErrorText } from './ui.tsx';

const OPERATIONS: GrantOperation[] = ['suggest', 'edit', 'publish'];
const OPERATION_HELP: Record<GrantOperation, string> = {
  suggest: '本文への提案を送れる (採否はこちらで決める)',
  edit: '下書きを書き換え、レビューを依頼できる',
  publish: 'こちらの承認なしで公開予約できる',
};

function Placements({
  postId,
  data,
  canManage,
  reload,
}: {
  postId: string;
  data: SyndicationOverview;
  canManage: boolean;
  reload: () => Promise<void>;
}) {
  const [org, setOrg] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>) => {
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

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await ap(`/posts/${postId}/placements`, { method: 'POST', json: { org: org.trim() } });
      setOrg('');
    });
  };

  return (
    <section className="dash-panel">
      <h2>ほかのサーバーの Org に掲載</h2>
      <p className="dash-muted dash-small">
        公開済みの記事を、ほかのサーバーの Org
        に掲載してもらうよう申請します。相手の編集者が承認すると、Org
        のページとフォロワーに配信されます。記事の正本はこのサーバーに残り、更新・削除は相手にも反映されます。
      </p>
      {canManage && (
        <form className="dash-row" onSubmit={submit}>
          <input
            type="text"
            value={org}
            onChange={(e) => setOrg(e.target.value)}
            placeholder="@org@example.com"
            aria-label="掲載を申請する Org"
            required
            style={{ flex: '1 1 16rem' }}
          />
          <button type="submit" className="dash-primary" disabled={busy || !data.published}>
            掲載を申請
          </button>
        </form>
      )}
      {!data.published && (
        <p className="dash-muted dash-small">記事を公開すると申請できるようになります。</p>
      )}
      <ErrorText error={error} />
      {data.placements.length === 0 ? (
        <p className="dash-muted dash-small">まだ申請はありません。</p>
      ) : (
        <ul className="dash-list">
          {data.placements.map((placement) => (
            <li key={placement.id}>
              <div>
                <a href={placement.org.url ?? placement.org.uri} rel="noopener noreferrer">
                  {actorName(placement.org)}
                </a>
                <span className="dash-small dash-muted">
                  {actorAddress(placement.org)} ・{' '}
                  {formatDateTime(new Date(placement.updatedAt).toISOString())}
                </span>
              </div>
              <div className="dash-actions">
                <span className="dash-badge" data-state={placement.status}>
                  {PLACEMENT_LABELS[placement.status]}
                </span>
                {canManage &&
                  (placement.status === 'pending' || placement.status === 'accepted') && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(() => ap(`/placements/${placement.id}`, { method: 'DELETE' }))
                      }
                    >
                      {placement.status === 'accepted' ? '掲載を取り下げる' : '申請を取り下げる'}
                    </button>
                  )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Grants({
  postId,
  data,
  canManage,
  reload,
}: {
  postId: string;
  data: SyndicationOverview;
  canManage: boolean;
  reload: () => Promise<void>;
}) {
  const [org, setOrg] = useState('');
  const [operations, setOperations] = useState<GrantOperation[]>(['edit']);
  const [days, setDays] = useState(30);
  const [members, setMembers] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>) => {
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

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const allowedMembers = members
      .split(/[\s,]+/)
      .map((m) => m.trim())
      .filter(Boolean);
    void run(async () => {
      await ap(`/posts/${postId}/grants`, {
        method: 'POST',
        json: {
          org: org.trim(),
          operations,
          expiresInDays: days,
          ...(allowedMembers.length > 0 && { allowedMembers }),
        },
      });
      setOrg('');
      setMembers('');
    });
  };

  const toggle = (operation: GrantOperation) =>
    setOperations((current) =>
      current.includes(operation)
        ? current.filter((o) => o !== operation)
        : OPERATIONS.filter((o) => o === operation || current.includes(o)),
    );

  return (
    <section className="dash-panel">
      <h2>編集の委任</h2>
      <p className="dash-muted dash-small">
        ほかのサーバーの Org
        に、この記事の編集を任せます。相手のメンバーは自分のサーバーから編集し、リビジョンにはそのメンバー本人が記録されます。取り消すと、次の操作からすぐに拒否されます。
      </p>
      {canManage && (
        <form className="dash-form" onSubmit={submit}>
          <label className="dash-field">
            <span>委任先の Org</span>
            <input
              type="text"
              value={org}
              onChange={(e) => setOrg(e.target.value)}
              placeholder="@org@example.com"
              required
            />
          </label>
          <fieldset className="dash-field">
            <legend>任せる操作</legend>
            {OPERATIONS.map((operation) => (
              <label key={operation} className="dash-check">
                <input
                  type="checkbox"
                  checked={operations.includes(operation)}
                  onChange={() => toggle(operation)}
                />
                <span>
                  {OPERATION_LABELS[operation]}
                  <span className="dash-muted dash-small"> ― {OPERATION_HELP[operation]}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="dash-row">
            <label className="dash-field">
              <span>期限</span>
              <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                <option value={7}>7 日</option>
                <option value={30}>30 日</option>
                <option value={90}>90 日</option>
                <option value={365}>1 年</option>
              </select>
            </label>
            <label className="dash-field" style={{ flex: '1 1 16rem' }}>
              <span>メンバーを限定 (任意)</span>
              <input
                type="text"
                value={members}
                onChange={(e) => setMembers(e.target.value)}
                placeholder="@user@example.com (空欄なら Org の全メンバー)"
              />
            </label>
          </div>
          <div>
            <button
              type="submit"
              className="dash-primary"
              disabled={busy || operations.length === 0}
            >
              委任する
            </button>
          </div>
        </form>
      )}
      <ErrorText error={error} />
      {data.grants.length === 0 ? (
        <p className="dash-muted dash-small">委任はありません。</p>
      ) : (
        <ul className="dash-list">
          {data.grants.map((grant) => (
            <li key={grant.id}>
              <div>
                {grant.org ? (
                  <a href={grant.org.url} rel="noopener noreferrer">
                    {grant.org.name}
                  </a>
                ) : (
                  <span>{grant.granteeActorUri}</span>
                )}
                <span className="dash-small dash-muted">
                  {grant.org ? `${grant.org.address} ・ ` : ''}
                  {grant.operations.map((o) => OPERATION_LABELS[o]).join('・')} ・ 期限{' '}
                  {formatDateTime(grant.expiresAt)}
                  {grant.allowedMembers && grant.allowedMembers.length > 0
                    ? ` ・ ${grant.allowedMembers.length} 人に限定`
                    : ''}
                </span>
              </div>
              <div className="dash-actions">
                <span className="dash-badge" data-state={grant.state}>
                  {GRANT_STATE_LABELS[grant.state]}
                </span>
                {canManage && (grant.state === 'active' || grant.state === 'invalid') && (
                  <button
                    type="button"
                    className="dash-danger"
                    disabled={busy}
                    onClick={() => void run(() => ap(`/grants/${grant.id}`, { method: 'DELETE' }))}
                  >
                    取り消す
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function SyndicationPanel({ postId }: { postId: string }) {
  const post = usePostData(postId);
  const overview = useResource(`syndication:${postId}`, () =>
    ap<SyndicationOverview>(`/posts/${encodeURIComponent(postId)}/syndication`),
  );
  if (post.error) return <ErrorText error={post.error} />;
  if (!post.data) return <p className="dash-muted">読み込み中…</p>;
  const canManage = post.data.role !== null && APPROVER_ROLES.has(post.data.role);

  return (
    <>
      <PostNav post={post.data.post} current="syndication" handle={post.data.actor.handle} />
      <h1>{post.data.revision.title || '(無題)'}</h1>
      {overview.error ? (
        <p className="dash-error" role="alert">
          連携の情報を読み込めませんでした。連合 (ActivityPub) プラグインが有効か確認してください。
        </p>
      ) : !overview.data ? (
        <p className="dash-muted">読み込み中…</p>
      ) : (
        <>
          {!canManage && (
            <p className="dash-muted dash-small">
              申請と委任を行えるのは、ブログの編集者以上です。
            </p>
          )}
          <div className="dash-pair">
            <Placements
              postId={postId}
              data={overview.data}
              canManage={canManage}
              reload={overview.reload}
            />
            <Grants
              postId={postId}
              data={overview.data}
              canManage={canManage}
              reload={overview.reload}
            />
          </div>
        </>
      )}
    </>
  );
}
