'use client';

import { useState } from 'react';
import { Link, useRouter } from 'waku';
import { api, errorMessage } from './api.ts';
import { useFederation } from './federation-context.ts';
import { ROLE_LABELS } from './dashboard-home.tsx';
import {
  STATUS_LABELS,
  STATUS_ORDER,
  formatDateTime,
  formatRemaining,
  groupByStatus,
  publicPostPath,
} from './format.ts';
import { useNow, useResource } from './hooks.ts';
import { APPROVER_ROLES } from './post-data.ts';
import { AgentPolicyForm } from './agent-policy-form.tsx';
import { OrgPanel } from './org-panel.tsx';
import { RevisionDisplayForm } from './revision-display-form.tsx';
import type { MyBlogJson, PostStatus, PostSummaryJson, PostWithRevisionJson } from './types.ts';
import { ErrorText, StatusBadge } from './ui.tsx';

const MANAGE_ROLES = new Set(['owner', 'admin']);

function PostRow({
  row,
  handle,
  now,
  onPublishNow,
}: {
  row: PostSummaryJson;
  handle: string;
  now: Date;
  /** Set only for approvers; shown on scheduled posts. */
  onPublishNow?: (row: PostSummaryJson) => void;
}) {
  const { post } = row;
  const remaining = post.scheduledAt ? formatRemaining(post.scheduledAt, now) : null;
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
        {post.status === 'scheduled' && onPublishNow && (
          <button type="button" className="dash-small" onClick={() => onPublishNow(row)}>
            今すぐ公開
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

  const publishNow = async (row: PostSummaryJson) => {
    const title = row.title || '(無題)';
    if (
      !window.confirm(
        `「${title}」を取り消し猶予を待たずに今すぐ公開しますか? 公開後の配信は取り消せません。`,
      )
    ) {
      return;
    }
    setError(null);
    try {
      await api(`/api/posts/${row.post.id}/publish-now`, { method: 'POST' });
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
                {...(canApprove && { onPublishNow: (r: PostSummaryJson) => void publishNow(r) })}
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
            AI エージェントが人間の承認なしに公開予約できる条件です。既定ではオフです。
          </p>
          <AgentPolicyForm blogId={blogId} />
        </section>
      </div>
      {entry.actor.kind === 'org' && (
        <div className="dash-grid dash-grid-wide">
          <OrgPanel blogId={blogId} />
        </div>
      )}
    </>
  );
}
