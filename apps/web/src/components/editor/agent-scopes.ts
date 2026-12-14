import type { AgentScope } from './types.ts';

export const SCOPE_LABELS: Record<AgentScope, { label: string; description: string }> = {
  'posts:read': {
    label: '記事を読む',
    description: '許可したブログの公開記事・下書き・リビジョンを読みます (必須)。',
  },
  'drafts:write': {
    label: '下書きを書く',
    description: '下書きの作成・更新と、修正提案の作成ができます。',
  },
  'assets:write': {
    label: '画像をアップロード',
    description: '記事用の画像をアップロードします。',
  },
  'review:request': {
    label: 'レビューを依頼',
    description: '下書きをレビュー待ちにします。公開には人間の承認が必要です。',
  },
  'posts:publish': {
    label: '承認なしで公開',
    description:
      'ブログの「エージェント公開ポリシー」が許す範囲で、人間の承認なしに公開を予約します。猶予時間内なら取り消せます。',
  },
};

export const scopeLabel = (scope: string): string =>
  scope in SCOPE_LABELS ? SCOPE_LABELS[scope as AgentScope].label : scope;
