'use client';

import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from './api.ts';
import { DiffView, TitleDiff } from './diff-view.tsx';
import { deliveryLabel, formatDateTime, formatRemaining, publicPostPath } from './format.ts';
import { useNow, useResource } from './hooks.ts';
import { MarkdownPreview } from './markdown-preview.tsx';
import { APPROVER_ROLES, loadPostData, type PostData } from './post-data.ts';
import { PostNav } from './post-nav.tsx';
import type { ChangeKind, PostJson, PostWithRevisionJson, RevisionJson } from './types.ts';
import { AuthorKindBadge, ErrorText } from './ui.tsx';

interface ReviewData extends PostData {
  published: RevisionJson | null;
}

async function loadReview(postId: string): Promise<ReviewData> {
  const data = await loadPostData(postId);
  const published =
    data.post.publishedRevisionId && data.post.publishedRevisionId !== data.revision.id
      ? (
          await api<PostWithRevisionJson>(
            `/api/posts/${encodeURIComponent(postId)}?version=published`,
          )
        ).revision
      : null;
  return { ...data, published };
}

/** datetime-local value -> ISO string with offset; empty means "as soon as allowed". */
const toIso = (local: string): string | undefined =>
  local ? new Date(local).toISOString() : undefined;

const DUE_POLL_MS = 5000;

function Countdown({ post, onDue }: { post: PostJson; onDue: () => void }) {
  const now = useNow(1000);
  const remaining = post.scheduledAt ? formatRemaining(post.scheduledAt, now) : null;
  const due = post.scheduledAt !== null && remaining === null;
  const onDueRef = useRef(onDue);
  useEffect(() => {
    onDueRef.current = onDue;
  });
  // Publishing runs in the queue consumer; poll until the status changes.
  useEffect(() => {
    if (!due) return;
    const id = setInterval(() => onDueRef.current(), DUE_POLL_MS);
    return () => clearInterval(id);
  }, [due]);
  if (!post.scheduledAt) return null;
  return (
    <div className="dash-form" style={{ gap: '0.25rem' }}>
      <span className="dash-small dash-muted">公開予定 {formatDateTime(post.scheduledAt)}</span>
      <span className="dash-countdown">{remaining ?? 'まもなく公開されます'}</span>
    </div>
  );
}

/** Delivery to other servers / RSS of a post that is on the site; polls once it is due. */
function DeliveryCountdown({ post, onDue }: { post: PostJson; onDue: () => void }) {
  const now = useNow(1000);
  const remaining = post.federationDueAt ? formatRemaining(post.federationDueAt, now) : null;
  const due = post.federationState === 'pending' && remaining === null;
  const onDueRef = useRef(onDue);
  useEffect(() => {
    onDueRef.current = onDue;
  });
  useEffect(() => {
    if (!due) return;
    const id = setInterval(() => onDueRef.current(), DUE_POLL_MS);
    return () => clearInterval(id);
  }, [due]);
  if (post.federationState === 'withheld') {
    return (
      <span className="dash-small dash-muted">
        配信を取り消しています。サイトには公開されたままです。
      </span>
    );
  }
  return (
    <div className="dash-form" style={{ gap: '0.25rem' }}>
      <span className="dash-small dash-muted">配信予定 {formatDateTime(post.federationDueAt)}</span>
      <span className="dash-countdown">{remaining ?? 'まもなく配信されます'}</span>
    </div>
  );
}

function DeliveryBadge({ post }: { post: PostJson }) {
  const now = useNow(1000);
  return (
    <span
      className="dash-badge"
      data-state={post.federationState === 'withheld' ? 'revoked' : 'pending'}
    >
      {deliveryLabel(post, now)}
    </span>
  );
}

function ReviewBody({
  data,
  reload,
  message,
  setMessage,
}: {
  data: ReviewData;
  reload: () => Promise<void>;
  message: string | null;
  setMessage: (message: string | null) => void;
}) {
  const { post, revision: head, published } = data;
  const [changeNote, setChangeNote] = useState(head.changeNote ?? '');
  const [changeKind, setChangeKind] = useState<ChangeKind | ''>(
    head.changeKind ?? (post.publishedRevisionId ? 'minor' : ''),
  );
  const [reviewNote, setReviewNote] = useState('');
  const [publishAt, setPublishAt] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canApprove = data.role !== null && APPROVER_ROLES.has(data.role);
  const isPublishedHead = post.publishedRevisionId === head.id;
  const meta = {
    changeNote: changeNote.trim() || null,
    changeKind: changeKind || null,
  };

  const run = async (action: () => Promise<string>) => {
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      setMessage(await action());
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  };

  const requestReview = () =>
    run(async () => {
      await api(`/api/posts/${post.id}/review`, {
        method: 'POST',
        json: { revisionId: head.id, note: reviewNote.trim() || null, ...meta },
      });
      return 'レビューを依頼しました。';
    });

  const approve = () =>
    run(async () => {
      const result = await api<{ dispatch: string; publish?: { status: string } }>(
        `/api/posts/${post.id}/approve`,
        { method: 'POST', json: { revisionId: head.id, ...meta, publishAt: toIso(publishAt) } },
      );
      if (result.dispatch === 'immediate' && result.publish?.status === 'published') {
        const state = (result.publish as { post?: PostJson }).post?.federationState;
        return state === 'pending'
          ? '承認し、サイトに公開しました。ほかのサーバーと RSS には猶予時間のあとに配信されます。'
          : '承認し、公開しました。';
      }
      if (result.publish?.status === 'blocked') {
        return '承認しました。プラグインが公開を保留しているため、あとで再試行します。';
      }
      return '承認しました。指定した日時にサイトに公開され、その猶予時間のあとに配信されます。';
    });

  const withdraw = () =>
    run(async () => {
      await api(`/api/posts/${post.id}/review`, { method: 'DELETE' });
      return 'レビュー依頼を取り下げました (下書きに戻りました)。';
    });

  const deliverNow = () => {
    const message =
      post.status === 'scheduled' && !post.publishedRevisionId
        ? '今すぐサイトに公開し、ほかのサーバーと RSS にも配信しますか? 配信は取り消せません。'
        : '猶予時間を待たずに、ほかのサーバーと RSS に今すぐ配信しますか? 配信は取り消せません。';
    if (!window.confirm(message)) return;
    return run(async () => {
      await api(`/api/posts/${post.id}/deliver-now`, { method: 'POST' });
      return '配信しました。';
    });
  };

  const withhold = () => {
    if (
      !window.confirm(
        'ほかのサーバーと RSS への配信を取り消しますか? サイトには公開されたままです。あとで「配信する」で再開できます。',
      )
    )
      return;
    return run(async () => {
      await api(`/api/posts/${post.id}/withhold-delivery`, { method: 'POST' });
      return '配信を取り消しました。サイトには公開されたままです。';
    });
  };

  const unpublish = () => {
    if (
      !window.confirm(
        post.federationState === 'delivered'
          ? 'サイトから非公開に戻しますか? 配信済みのため、ほかのサーバーには削除 (Delete) を送ります。'
          : '非公開に戻しますか? まだ配信していないので、ほかのサーバーには何も送りません。',
      )
    )
      return;
    return run(async () => {
      await api(`/api/posts/${post.id}/unpublish`, { method: 'POST' });
      return '非公開に戻しました (下書きになりました)。';
    });
  };

  const awaitingDelivery =
    post.publishedRevisionId !== null &&
    (post.federationState === 'pending' || post.federationState === 'withheld');

  const cancelSchedule = () => {
    if (!window.confirm('公開予約を取り消して下書きに戻しますか? 承認は無効になります。')) return;
    return run(async () => {
      await api(`/api/posts/${post.id}/publish-schedule`, { method: 'DELETE' });
      return '公開予約を取り消しました。';
    });
  };

  return (
    <>
      <PostNav post={post} current="review" handle={data.actor.handle} />

      <section className="dash-panel">
        <div className="dash-row">
          <h2>{head.title}</h2>
          <AuthorKindBadge kind={head.authorKind} clientId={head.agentClientId} />
        </div>
        <span className="dash-small dash-muted">
          r{head.number} ・ 作成 {formatDateTime(head.createdAt)}
          {head.authorKind === 'agent' && ' ・ このリビジョンは AI エージェントが書きました'}
        </span>
        {post.status === 'scheduled' && <Countdown post={post} onDue={() => void reload()} />}
        {awaitingDelivery && <DeliveryCountdown post={post} onDue={() => void reload()} />}
        {isPublishedHead && (
          <p className="dash-small">
            このリビジョンは公開中です。{' '}
            <a href={publicPostPath(data.actor.handle, post.slug)}>公開ページを開く</a>
          </p>
        )}
      </section>

      {!isPublishedHead && (
        <section className="dash-form">
          <h3>
            {published ? `公開中のリビジョン (r${published.number}) との差分` : '初めての公開です'}
          </h3>
          {published ? (
            <>
              <TitleDiff before={published.title} after={head.title} />
              <DiffView
                before={published.bodyMd}
                after={head.bodyMd}
                beforeLabel={`公開中 r${published.number}`}
                afterLabel={`今回 r${head.number}`}
              />
            </>
          ) : (
            <p className="dash-muted dash-small">比較する公開リビジョンはありません。</p>
          )}
          <div>
            <button type="button" onClick={() => setShowPreview((v) => !v)}>
              {showPreview ? 'プレビューを閉じる' : 'このリビジョンをプレビュー'}
            </button>
          </div>
          {showPreview && (
            <div className="editor-preview">
              <MarkdownPreview source={head.bodyMd} delayMs={0} />
            </div>
          )}
        </section>
      )}

      {!isPublishedHead && post.status !== 'scheduled' && (
        <section className="dash-panel">
          <h3>{post.status === 'draft' ? 'レビューを依頼する' : '承認する'}</h3>
          <label className="dash-field">
            変更メモ (公開時の更新履歴に載ります、任意)
            <textarea
              rows={3}
              maxLength={1000}
              value={changeNote}
              onChange={(e) => setChangeNote(e.target.value)}
            />
          </label>
          <div className="dash-row" role="radiogroup" aria-label="変更の種類">
            <span className="dash-small dash-muted">変更の種類</span>
            {(['major', 'minor', ''] as const).map((kind) => (
              <label key={kind || 'none'} className="dash-row dash-small">
                <input
                  type="radio"
                  name="changeKind"
                  checked={changeKind === kind}
                  onChange={() => setChangeKind(kind)}
                />
                {kind === 'major'
                  ? '大きな変更 (major)'
                  : kind === 'minor'
                    ? '小さな修正 (minor)'
                    : '指定しない'}
              </label>
            ))}
          </div>

          {post.status === 'draft' && (
            <>
              <label className="dash-field">
                レビュアーへのメモ (任意)
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                />
              </label>
              <div>
                <button
                  type="button"
                  className="dash-primary"
                  disabled={pending}
                  onClick={() => void requestReview()}
                >
                  レビュー依頼
                </button>
              </div>
            </>
          )}

          {post.status === 'awaiting_approval' && (
            <>
              <label className="dash-field">
                公開日時 (任意。空なら承認後すぐサイトに公開)
                <input
                  type="datetime-local"
                  value={publishAt}
                  onChange={(e) => setPublishAt(e.target.value)}
                />
              </label>
              <p className="dash-small dash-muted">
                承認するとサイトにすぐ公開され、ほかのサーバー (ActivityPub) と RSS
                には猶予時間のあとに配信されます。配信までは配信を取り消したり、非公開に戻したりできます。
                承認はこのリビジョン (r{head.number})
                に対して行われます。承認後に本文が更新されると承認は無効になります。
                承認はログイン中の Web セッションからのみ行えます (MCP /
                エージェントのトークンでは不可)。
              </p>
              <div className="dash-row">
                <button
                  type="button"
                  className="dash-primary"
                  disabled={pending || !canApprove}
                  onClick={() => void approve()}
                  title={canApprove ? undefined : '承認できるのはオーナー・管理者・編集者です'}
                >
                  承認する
                </button>
                <button type="button" disabled={pending} onClick={() => void withdraw()}>
                  依頼を取り下げる
                </button>
              </div>
              {!canApprove && (
                <p className="dash-small dash-muted">あなたのロールでは承認できません。</p>
              )}
            </>
          )}
        </section>
      )}

      {post.status === 'scheduled' && (
        <section className="dash-panel">
          <h3>公開予約</h3>
          <p className="dash-small dash-muted">
            サイトに公開されるまでは取り消せます。ほかのサーバー (ActivityPub) と RSS
            には、サイトへの公開から猶予時間のあとに配信されます。「今すぐ配信」はサイトへの公開と配信を両方前倒しします。配信は取り消せません。
          </p>
          <div className="dash-row">
            {canApprove && (
              <button
                type="button"
                className="dash-primary"
                disabled={pending}
                onClick={() => void deliverNow()}
              >
                今すぐ配信
              </button>
            )}
            <button
              type="button"
              className="dash-danger"
              disabled={pending}
              onClick={() => void cancelSchedule()}
            >
              予約を取り消す
            </button>
          </div>
        </section>
      )}

      {awaitingDelivery && post.status !== 'scheduled' && (
        <section className="dash-panel">
          <h3>
            配信 <DeliveryBadge post={post} />
          </h3>
          <p className="dash-small dash-muted">
            サイトには公開済みです。ほかのサーバー (ActivityPub) と RSS
            への配信は取り返せないため、猶予時間のあとに行います。それまでは配信を取り消したり、非公開に戻したりできます
            (まだ配信していないので、ほかのサーバーには何も送りません)。
          </p>
          {canApprove ? (
            <div className="dash-row">
              <button
                type="button"
                className="dash-primary"
                disabled={pending}
                onClick={() => void deliverNow()}
              >
                {post.federationState === 'withheld' ? '配信する' : '今すぐ配信'}
              </button>
              {post.federationState === 'pending' && (
                <button type="button" disabled={pending} onClick={() => void withhold()}>
                  配信を取り消す
                </button>
              )}
              <button
                type="button"
                className="dash-danger"
                disabled={pending}
                onClick={() => void unpublish()}
              >
                非公開に戻す
              </button>
            </div>
          ) : (
            <p className="dash-small dash-muted">
              配信を操作できるのはオーナー・管理者・編集者です。
            </p>
          )}
        </section>
      )}

      {message && <p className="dash-small">{message}</p>}
      <ErrorText error={error} />
    </>
  );
}

export function ReviewPanel({ postId }: { postId: string }) {
  const data = useResource(`review:${postId}`, () => loadReview(postId));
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
      <ReviewBody
        key={data.data.revision.id + data.data.post.status}
        data={data.data}
        reload={data.reload}
        message={message}
        setMessage={setMessage}
      />
    </div>
  );
}
