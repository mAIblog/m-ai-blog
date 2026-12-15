import type { PostStatus } from './types.ts';

export const STATUS_LABELS: Record<PostStatus, string> = {
  draft: '下書き',
  awaiting_approval: '承認待ち',
  scheduled: '予約',
  published: '公開',
};

export const STATUS_ORDER: readonly PostStatus[] = [
  'draft',
  'awaiting_approval',
  'scheduled',
  'published',
];

/** Groups list rows by post status, keeping the order inside each group. */
export function groupByStatus<
  T extends { post: { status: PostStatus; publishedRevisionId?: string | null } },
>(rows: readonly T[]): Record<PostStatus, T[]> {
  const groups: Record<PostStatus, T[]> = {
    draft: [],
    awaiting_approval: [],
    scheduled: [],
    published: [],
  };
  for (const row of rows) {
    groups[row.post.status].push(row);
    // A live post that is being reworked still counts as published: its public
    // version stays online while the new draft or review is in progress.
    if (row.post.status !== 'published' && row.post.publishedRevisionId) {
      groups.published.push(row);
    }
  }
  return groups;
}

/** "あと 3 分 05 秒" style countdown; null once the time has passed. */
export function formatRemaining(target: Date | string, now: Date): string | null {
  const ms = new Date(target).getTime() - now.getTime();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const total = Math.ceil(ms / 1000);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `あと ${days} 日 ${hours} 時間`;
  if (hours > 0) return `あと ${hours} 時間 ${minutes} 分`;
  return `あと ${minutes} 分 ${String(seconds).padStart(2, '0')} 秒`;
}

/** "あと 7 分" style (rounded up to minutes) for badges; null once the time has passed. */
export function formatRemainingMinutes(target: Date | string, now: Date): string | null {
  const ms = new Date(target).getTime() - now.getTime();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const minutes = Math.ceil(ms / 60_000);
  if (minutes >= 24 * 60) return `あと ${Math.floor(minutes / (24 * 60))} 日`;
  if (minutes >= 60) {
    const rest = minutes % 60;
    return `あと ${Math.floor(minutes / 60)} 時間${rest > 0 ? ` ${rest} 分` : ''}`;
  }
  return `あと ${minutes} 分`;
}

/** Badge text of a post's delivery to other servers / RSS, or null when there is none to show. */
export function deliveryLabel(
  post: { federationState: string | null; federationDueAt: string | null },
  now: Date,
): string | null {
  if (post.federationState === 'withheld') return '配信を取り消し中';
  if (post.federationState !== 'pending') return null;
  const remaining = post.federationDueAt ? formatRemainingMinutes(post.federationDueAt, now) : null;
  return remaining ? `配信待ち (${remaining})` : '配信待ち (まもなく配信)';
}

const dateTimeFormat = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export const formatDateTime = (value: Date | string | null): string =>
  value ? dateTimeFormat.format(new Date(value)) : '-';

export function authorLabel(revision: {
  authorKind: 'human' | 'agent';
  agentClientId: string | null;
}): string {
  if (revision.authorKind === 'agent') {
    return revision.agentClientId ? `AI (${revision.agentClientId})` : 'AI';
  }
  return '人間';
}

/** Public URL of a post: /@handle/slug. */
export const publicPostPath = (handle: string, slug: string): string =>
  `/@${encodeURIComponent(handle)}/${encodeURIComponent(slug)}`;
