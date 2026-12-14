'use client';

import { useState, type FormEvent } from 'react';
import { Link, useRouter } from 'waku';
import { api, errorMessage, isApiError } from './api.ts';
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
import { AgentPolicyForm } from './agent-policy-form.tsx';
import { RevisionDisplayForm } from './revision-display-form.tsx';
import type { MyBlogJson, PostStatus, PostSummaryJson, PostWithRevisionJson } from './types.ts';
import { ErrorText, StatusBadge } from './ui.tsx';

const MANAGE_ROLES = new Set(['owner', 'admin']);

const formText = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

function InviteMemberForm({ blogId }: { blogId: string }) {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setError(null);
    setMessage(null);
    try {
      await api(`/api/blogs/${blogId}/members`, {
        method: 'POST',
        json: { email: formText(form, 'email'), role: formText(form, 'role') },
      });
      setMessage('メンバーを追加しました。');
      formElement.reset();
    } catch (e) {
      setError(
        isApiError(e) && e.status === 404
          ? 'このメールアドレスのユーザーが見つかりません (先にサインアップしてもらってください)'
          : errorMessage(e),
      );
    }
  };

  return (
    <form className="dash-form" onSubmit={onSubmit}>
      <div className="dash-row">
        <label>
          メールアドレス
          <input name="email" type="email" required />
        </label>
        <label>
          ロール
          <select name="role" defaultValue="author">
            <option value="author">執筆者 (自分の記事のみ編集)</option>
            <option value="editor">編集者 (承認できる)</option>
            <option value="admin">管理者</option>
          </select>
        </label>
        <button type="submit">招待</button>
      </div>
      {message && <p className="dash-small">{message}</p>}
      <ErrorText error={error} />
    </form>
  );
}

function PostRow({ row, handle, now }: { row: PostSummaryJson; handle: string; now: Date }) {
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
      <div className="dash-row">
        <StatusBadge status={post.status} />
        {post.publishedRevisionId && post.status !== 'published' && (
          <span className="dash-badge" data-status="published">
            公開中の版あり
          </span>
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
              <PostRow key={row.post.id} row={row} handle={entry.actor.handle} now={now} />
            ))}
          </ul>
        )}
      </section>

      <div className="dash-grid">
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
        {entry.actor.kind === 'org' && canManage && (
          <section className="dash-panel">
            <h2>メンバーを招待</h2>
            <p className="dash-muted dash-small">
              登録済みのユーザーをメールアドレスで追加します。
            </p>
            <InviteMemberForm blogId={blogId} />
          </section>
        )}
      </div>
    </>
  );
}
