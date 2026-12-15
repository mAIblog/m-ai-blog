import { z } from 'zod';

export const settingsSchema = z.object({
  updateDebounceSeconds: z.number().int().min(0).max(3600).default(180).meta({
    title: '更新の集約時間 (秒)',
    description:
      '公開済みの記事を更新したとき、Update を配るまで待つ時間。連続した修正は最後のリビジョンだけを配ります。0 で即時。',
  }),
  blockedHosts: z.array(z.string().trim().min(1).max(253)).max(1000).default([]).meta({
    title: 'ブロックするホスト',
    description:
      'ここに書いたホストとは受信も送信もしません (1 行に 1 つ)。管理画面の「モデレーション」で登録したドメインブロックと同じ扱いです。',
  }),
  memberCacheSeconds: z.number().int().min(0).max(3600).default(300).meta({
    title: 'Org メンバー一覧のキャッシュ (秒)',
    description:
      '編集を委任した相手の Org のメンバー一覧を覚えておく時間。相手側でメンバーを外してから、こちらで編集を断るようになるまでの最大の遅れです。',
  }),
});

export type ApSettings = z.output<typeof settingsSchema>;

export const PLUGIN_NAME = 'activitypub';
export const PLUGIN_VERSION = '0.1.0';
