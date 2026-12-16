'use client';

import { useState } from 'react';
import { Link, useRouter } from 'waku';
import { api, errorMessage } from './api.ts';
import { useFederation } from './federation-context.ts';
import { useZennImport } from './zenn-import-context.ts';
import { ROLE_LABELS } from './dashboard-home.tsx';
import {
  STATUS_LABELS,
  STATUS_ORDER,
  deliveryLabel,
  formatDateTime,
  formatRemaining,
  groupByStatus,
  publicPostPath,
} from './format.ts';
import { useNow, useResource } from './hooks.ts';
import { APPROVER_ROLES } from './post-data.ts';
import { ContactSettingsForm } from '../contact-settings.tsx';
import { ReactionSettingsForm } from './reaction-settings.tsx';
import { AgentPolicyForm } from './agent-policy-form.tsx';
import { BlogAppearanceForm } from './blog-appearance-form.tsx';
import { OrgPanel } from './org-panel.tsx';
import { RevisionDisplayForm } from './revision-display-form.tsx';
import type { MyBlogJson, PostStatus, PostSummaryJson, PostWithRevisionJson } from './types.ts';
import { ErrorText, StatusBadge } from './ui.tsx';

const MANAGE_ROLES = new Set(['owner', 'admin']);

function PostRow({
  row,
  handle,
  now,
  onDeliverNow,
  onWithhold,
}: {
  row: PostSummaryJson;
  handle: string;
  now: Date;
  /** Set only for approvers; shown on scheduled posts and posts waiting for delivery. */
  onDeliverNow?: (row: PostSummaryJson) => void;
  onWithhold?: (row: PostSummaryJson) => void;
}) {
  const { post } = row;
  const remaining = post.scheduledAt ? formatRemaining(post.scheduledAt, now) : null;
  const delivery = post.publishedRevisionId ? deliveryLabel(post, now) : null;
  const canDeliverNow =
    post.status === 'scheduled' ||
    (post.publishedRevisionId !== null &&
      (post.federationState === 'pending' || post.federationState === 'withheld'));
  return (
    <li>
      <div>
        <Link to={`/dashboard/posts/${post.id}`} className="dash-title-link">
          {row.title || '(無題)'}
        </Link>
        <span className="dash-small dash-muted">
          /{post.slug} ・ 更新 {formatDateTime(post.updatedAt)}
          {post.status === 'scheduled' && post.scheduledAt
            ? ` ・ 公開予定 ${formatDateTime(post.scheduledAt)}${remaining ? ` (${remaining})` : ''}`
            : ''}
        </span>
      </div>
      <div className="dash-row dash-actions">
        <StatusBadge status={post.status} />
        {post.publishedRevisionId && post.status !== 'published' && (
          <span className="dash-badge" data-status="published">
            公開中のリビジョンあり
          </span>
        )}
        {delivery && (
          <span
            className="dash-badge"
            data-state={post.federationState === 'withheld' ? 'revoked' : 'pending'}
            title="ほかのサーバーと RSS への配信"
          >
            {delivery}
          </span>
        )}
        {canDeliverNow && onDeliverNow && (
          <button type="button" className="dash-small" onClick={() => onDeliverNow(row)}>
            {post.federationState === 'withheld' && post.status !== 'scheduled'
              ? '配信する'
              : '今すぐ配信'}
          </button>
        )}
        {post.federationState === 'pending' && onWithhold && (
          <button type="button" className="dash-small" onClick={() => onWithhold(row)}>
            配信を取り消す
          </button>
        )}
        {post.status !== 'draft' && (
          <Link to={`/dashboard/posts/${post.id}/review`} className="dash-small">
            承認・予約
          </Link>
        )}
        {post.publishedRevisionId && (
          <a href={publicPostPath(handle, post.slug)} className="dash-small">
            公開ページ
          </a>
        )}
      </div>
    </li>
  );
}

export function BlogDashboard({ blogId }: { blogId: string }) {
  const router = useRouter();
  const now = useNow(1000);
  const federation = useFederation();
  const zennImport = useZennImport();
  const mine = useResource('my-blogs', () => api<{ blogs: MyBlogJson[] }>('/api/blogs'));
  const posts = useResource(`posts:${blogId}`, () =>
    api<{ posts: PostSummaryJson[] }>(
      `/api/posts?blogId=${encodeURIComponent(blogId)}&status=all&limit=100`,
    ),
  );
  const [tab, setTab] = useState<PostStatus>('draft');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const entry = mine.data?.blogs.find((b) => b.blog.id === blogId);
  if (mine.data && !entry) {
    return <p className="dash-error">このブログにはアクセスできません。</p>;
  }
  if (!entry) return <p className="dash-muted">読み込み中…</p>;

  const groups = groupByStatus(posts.data?.posts ?? []);
  const canManage = MANAGE_ROLES.has(entry.role);
  const canApprove = APPROVER_ROLES.has(entry.role);

  const deliverNow = async (row: PostSummaryJson) => {
    const title = row.title || '(無題)';
    const message =
      row.post.status === 'scheduled' && !row.post.publishedRevisionId
        ? `「${title}」を今すぐサイトに公開し、ほかのサーバーと RSS にも配信しますか? 配信は取り消せません。`
        : `「${title}」を猶予時間を待たずに、ほかのサーバーと RSS に今すぐ配信しますか? 配信は取り消せません。`;
    if (!window.confirm(message)) return;
    setError(null);
    try {
      await api(`/api/posts/${row.post.id}/deliver-now`, { method: 'POST' });
    } catch (e) {
      setError(errorMessage(e));
    }
    await posts.reload();
  };

  const withhold = async (row: PostSummaryJson) => {
    const title = row.title || '(無題)';
    if (
      !window.confirm(
        `「${title}」のほかのサーバーと RSS への配信を取り消しますか? サイトには公開されたままです。あとで「配信する」で再開できます。`,
      )
    ) {
      return;
    }
    setError(null);
    try {
      await api(`/api/posts/${row.post.id}/withhold-delivery`, { method: 'POST' });
    } catch (e) {
      setError(errorMessage(e));
    }
    await posts.reload();
  };

  const createPost = async () => {
    setCreating(true);
    setError(null);
    try {
      const created = await api<PostWithRevisionJson>('/api/posts', {
        method: 'POST',
        json: { blogId, title: '無題の記事', bodyMd: '' },
      });
      void router.push(`/dashboard/posts/${created.post.id}`);
    } catch (e) {
      setError(errorMessage(e));
      setCreating(false);
    }
  };

  return (
    <>
      <div className="dash-row" style={{ justifyContent: 'space-between' }}>
        <div className="dash-form" style={{ gap: '0.25rem' }}>
          <h1>{entry.blog.title}</h1>
          <span className="dash-muted dash-small">
            @{entry.actor.handle} ・ {entry.actor.kind === 'org' ? 'Org' : '個人'} ・{' '}
            {ROLE_LABELS[entry.role]}
            {federation && entry.actor.kind === 'org' && (
              <>
                {' ・ '}
                <Link to={`/dashboard/blogs/${blogId}/federation`}>ほかのサーバーとの連携</Link>
              </>
            )}
            {zennImport && (
              <>
                {' ・ '}
                <Link to={`/dashboard/blogs/${blogId}/import`}>Zenn から取り込む</Link>
              </>
            )}
          </span>
        </div>
        <button
          type="button"
          className="dash-primary"
          onClick={() => void createPost()}
          disabled={creating}
        >
          新しい記事を書く
        </button>
      </div>
      <ErrorText error={error} />

      <section className="dash-form">
        <div className="dash-tabs" role="tablist">
          {STATUS_ORDER.map((status) => (
            <button
              key={status}
              type="button"
              role="tab"
              aria-selected={tab === status}
              onClick={() => setTab(status)}
            >
              {STATUS_LABELS[status]} ({groups[status].length})
            </button>
          ))}
        </div>
        <ErrorText error={posts.error} />
        {tab === 'scheduled' && (
          <p className="dash-muted dash-small">
            公開日時を指定して承認した記事と、エージェントが猶予時間のあとに公開する記事です。サイトに公開されるまでは取り消せます。「今すぐ配信」でサイトへの公開とほかのサーバー・RSS
            への配信を前倒しできます。
          </p>
        )}
        {tab === 'published' && (
          <p className="dash-muted dash-small">
            承認するとサイトにはすぐ公開され、ほかのサーバーと RSS
            には猶予時間のあとに配信されます。「配信待ち」の間は配信を取り消せます。
          </p>
        )}
        {groups[tab].length === 0 ? (
          <p className="dash-muted dash-small">{STATUS_LABELS[tab]}の記事はありません。</p>
        ) : (
          <ul className="dash-list">
            {groups[tab].map((row) => (
              <PostRow
                key={row.post.id}
                row={row}
                handle={entry.actor.handle}
                now={now}
                {...(canApprove && {
                  onDeliverNow: (r: PostSummaryJson) => void deliverNow(r),
                  onWithhold: (r: PostSummaryJson) => void withhold(r),
                })}
              />
            ))}
          </ul>
        )}
      </section>

      <div className="dash-grid dash-grid-wide">
        <section className="dash-panel">
          <h2>リビジョン表示</h2>
          <p className="dash-muted dash-small">
            公開ページに更新日・更新履歴・差分をどこまで出すかを決めます。記事ごとに上書きできます。
          </p>
          <RevisionDisplayForm target={{ kind: 'blog', blogId }} canEdit={canManage} />
        </section>
        <section className="dash-panel">
          <h2>エージェント公開ポリシー</h2>
          <p className="dash-muted dash-small">
            AI
            エージェントが人間の承認なしに公開できる条件と、配信の前倒しの可否です。既定ではオフです。
          </p>
          <AgentPolicyForm blogId={blogId} />
        </section>
      </div>
      {canManage && (
        <div className="dash-grid dash-grid-wide">
          <section className="dash-panel">
            <h2>見た目</h2>
            <p className="dash-muted dash-small">
              公開ページ (/@{entry.actor.handle})
              に出すアイコン・ヘッダー画像と、アクセントカラーです。未設定の項目はサイトの既定のままです。
            </p>
            <BlogAppearanceForm blogId={blogId} />
          </section>
          <section className="dash-panel">
            <h2>問い合わせフォーム</h2>
            <p className="dash-muted dash-small">
              読者がこのブログの著者に連絡できるフォーム (/@{entry.actor.handle}/contact)
              です。任意で、既定では無効です。有効にするとブログのトップと記事ページにリンクが出ます。ページには「サイトの運営者への問い合わせではない」ことを明記します。
            </p>
            <ContactSettingsForm
              endpoint={`/api/blogs/${blogId}/contact`}
              publicPath={`/@${entry.actor.handle}/contact`}
              variant="dash"
            />
          </section>
          <section className="dash-panel">
            <h2>リアクション</h2>
            <p className="dash-muted dash-small">
              ログインしている読者が、記事に絵文字 (👍 ❤️ 🎉 😄 🤔)
              でリアクションできます。ほかのサーバーからのいいね・絵文字リアクションも件数に含めます。公開するのは種類ごとの件数だけで、誰がリアクションしたかは表示しません。
            </p>
            <ReactionSettingsForm blogId={blogId} canEdit={canManage} />
          </section>
        </div>
      )}
      {entry.actor.kind === 'org' && (
        <div className="dash-grid dash-grid-wide">
          <OrgPanel blogId={blogId} />
        </div>
      )}
    </>
  );
}
