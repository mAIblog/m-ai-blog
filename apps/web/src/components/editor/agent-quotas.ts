import type { AgentQuotaKind } from './types.ts';

/** Daily agent quotas (design §5.1), in display order. */
export const AGENT_QUOTA_LABELS: ReadonlyArray<readonly [AgentQuotaKind, string]> = [
  ['drafts', '下書きの新規作成'],
  ['reviews', 'レビュー依頼'],
  ['publishes', 'エージェントによる公開 (配信の前倒しを含む)'],
  ['uploads', '画像のアップロード'],
  ['imports', 'Zenn からの取り込み (記事数)'],
];

/** "3 / 20", or 禁止 when the limit is 0. */
export const usageText = (used: number, limit: number): string =>
  limit === 0 ? '0 (禁止)' : `${used} / ${limit}`;
