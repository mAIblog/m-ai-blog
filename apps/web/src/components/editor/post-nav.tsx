'use client';

import { Link } from 'waku';
import { useFederation } from './federation-context.ts';
import { useTranslations } from './translations-context.ts';
import { publicPostPath } from './format.ts';
import type { PostJson } from './types.ts';
import { StatusBadge } from './ui.tsx';

export type PostTab = 'edit' | 'review' | 'revisions' | 'translations' | 'syndication';

const TABS: Array<{ tab: PostTab; label: string; suffix: string }> = [
  { tab: 'edit', label: '編集', suffix: '' },
  { tab: 'review', label: 'レビュー・承認', suffix: '/review' },
  { tab: 'revisions', label: 'リビジョン', suffix: '/revisions' },
];

// Language versions; only when the i18n plugin is built in.
const TRANSLATIONS_TAB = { tab: 'translations', label: '翻訳', suffix: '/translations' } as const;

// Cross-server publishing and delegated editing; only on instances that federate.
const FEDERATION_TAB = { tab: 'syndication', label: '連携・委任', suffix: '/syndication' } as const;

export function PostNav({
  post,
  current,
  handle,
}: {
  post: PostJson;
  current: PostTab;
  handle?: string | null;
}) {
  const translations = useTranslations();
  const federation = useFederation();
  const tabs = [
    ...TABS,
    ...(translations ? [TRANSLATIONS_TAB] : []),
    ...(federation ? [FEDERATION_TAB] : []),
  ];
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
        {tabs.map(({ tab, label, suffix }) => (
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
