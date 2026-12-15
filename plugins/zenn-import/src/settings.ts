import { z } from 'zod';

export const PLUGIN_NAME = 'zenn-import';
export const PLUGIN_VERSION = '0.1.0';

export const settingsSchema = z.object({
  maxArticles: z.number().int().min(1).max(2000).default(500).meta({
    title: '1 回に取り込める記事数の上限',
    description:
      'これを超える分はプレビューに出しません (Zenn のユーザー名では新しい順に数えます)。',
  }),
  maxArchiveMb: z.number().int().min(1).max(100).default(50).meta({
    title: 'zip の大きさの上限 (MB)',
    description: 'アップロードする zip と、GitHub から取得するリポジトリの zip の上限です。',
  }),
  maxArchiveFiles: z.number().int().min(10).max(50000).default(5000).meta({
    title: 'zip のファイル数の上限',
    description: 'zip に含まれるファイル (ディレクトリを含む) の数の上限です。',
  }),
  batchSize: z.number().int().min(1).max(20).default(3).meta({
    title: '1 回のキュー処理で扱う記事数',
    description:
      '取り込みはキューで少しずつ進めます。Workers の 1 回の実行で使えるサブリクエストに収まるよう小さめにしてください。',
  }),
  defaultCanonical: z.enum(['zenn', 'self']).default('zenn').meta({
    title: '正とする記事の既定値',
    description:
      'zenn: Zenn の元記事を正とします (rel=canonical を zenn.dev に向けます)。self: このブログの記事を正とします。',
  }),
  allowZennUsername: z.boolean().default(true).meta({
    title: 'Zenn のユーザー名での取り込みを許可する',
    description:
      'Zenn の非公式 API を使います。ほかの人の公開記事も取得できてしまうため、取り込む人は自分の記事であることへの同意が必要です。',
  }),
});

export type ZennImportSettings = z.output<typeof settingsSchema>;
