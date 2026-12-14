'use client';

import { Link } from 'waku';
import { publicPostPath } from './format.ts';
import type { PostJson } from './types.ts';
import { StatusBadge } from './ui.tsx';

export type PostTab = 'edit' | 'review' | 'revisions';

const TABS: Array<{ tab: PostTab; label: string; suffix: string }> = [
  { tab: 'edit', label: '編集', suffix: '' },
  { tab: 'review', label: 'レビュー・承認', suffix: '/review' },
  { tab: 'revisions', label: 'リビジョン', suffix: '/revisions' },
];

export function PostNav({
  post,
  current,
  handle,
}: {
  post: PostJson;
  current: PostTab;
  handle?: string | null;
}) {
  return (
    <div className="dash-form" style={{ gap: '0.5rem' }}>
      <div className="dash-row">
        <Link to={`/dashboard/blogs/${post.blogId}`} className="dash-small">
          ← 記事一覧
        </Link>
        <StatusBadge status={post.status} />
        {post.publishedRevisionId && handle && (
          <a href={publicPostPath(handle, post.slug)} className="dash-small">
            公開ページを開く
          </a>
        )}
      </div>
      <nav className="dash-tabs" aria-label="記事">
        {TABS.map(({ tab, label, suffix }) => (
          <Link
            key={tab}
            to={`/dashboard/posts/${post.id}${suffix}`}
            aria-current={tab === current ? 'page' : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
