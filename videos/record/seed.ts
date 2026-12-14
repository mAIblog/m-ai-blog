import { ApiClient } from './lib/api.ts';

export const PASSWORD = 'demo-password-2026';
/** Grace period between approval and publication on the demo instance (shown in the approve scenes). */
export const GRACE_MINUTES = 10;

export interface DemoUser {
  key: 'admin' | 'sora' | 'kai' | 'riku';
  email: string;
  name: string;
}

export const USERS: Record<DemoUser['key'], DemoUser> = {
  admin: { key: 'admin', email: 'admin@example.com', name: 'サイト管理者' },
  sora: { key: 'sora', email: 'sora@example.com', name: '空野そら' },
  kai: { key: 'kai', email: 'kai@example.com', name: '海野かい' },
  riku: { key: 'riku', email: 'riku@example.com', name: '陸田りく' },
};

/** Who the sign-up scene registers (through an invite link). */
export const NEWCOMER = { email: 'hana@example.com', name: '花井はな' };

export interface SeedResult {
  origin: string;
  inviteToken: string;
  blogs: { sora: string; kai: string; org: string };
  posts: {
    /** Published, with a newer revision awaiting approval (approve scene: diff against the published one). */
    workers: { id: string; slug: string };
    /** First publication awaiting approval (schedule scene). */
    r2: { id: string; slug: string };
    /** Draft with content (review-request scene). */
    d1: { id: string; slug: string };
    /** Published (public page, suggestions). */
    markdown: { id: string; slug: string };
  };
}

interface PostWithRevision {
  post: { id: string; slug: string; status: string; headRevisionId: string };
  revision: { id: string };
}

const WORKERS_V1 = `Cloudflare Workers でブログを動かすと、サーバーの面倒を見ずに済みます。

## なぜ Workers なのか

- リクエストのたびに起動するので、待機中の費用がかからない
- D1、R2、KV、Queues がひとつの設定ファイルでつながる
- 世界中のエッジで動く

:::message
この記事は mAIblog のデモ用です。
:::
`;

const WORKERS_V2 = `Cloudflare Workers でブログを動かすと、サーバーの面倒を見ずに済みます。
この記事では、mAIblog を例に構成を紹介します。

## なぜ Workers なのか

- リクエストのたびに起動するので、待機中の費用がかからない
- D1、R2、KV、Queues がひとつの設定ファイルでつながる
- 世界中のエッジで動く
- Wrangler でローカルでもほぼ同じ環境を再現できる

## 構成

| 役割 | 使うもの |
| --- | --- |
| 記事とユーザー | D1 |
| 画像 | R2 |
| 配信の非同期処理 | Queues |

:::message
この記事は mAIblog のデモ用です。
:::
`;

const MARKDOWN = `Zenn 互換の記法がそのまま使えます。

## メッセージ

:::message
補足はメッセージで目立たせます。
:::

:::message alert
注意はこちら。
:::

## アコーディオン

:::details 詳しく見る
折りたたんだ中身です。
:::

## コード

\`\`\`ts
export default {
  fetch: () => new Response('hello'),
};
\`\`\`
`;

const R2 = `R2 に置いた画像を、Workers から配信する方法をまとめます。

## アップロード

エディタに画像をドラッグすると、R2 に保存されて本文に記法が入ります。

## 配信

\`/media/\` 以下のパスで、キャッシュ付きで返します。
`;

const D1 = `D1 のマイグレーションは、本番に当てる前に必ずローカルで確かめます。

## 手順

1. \`pnpm db:generate\` でマイグレーションを作る
2. \`pnpm db:migrate:local\` でローカルに当てる
3. 動作を確かめてから本番に当てる
`;

const KAI_POSTS = [
  {
    slug: 'harbor-morning',
    title: '朝の港を撮りに行った',
    emoji: '⛵',
    topics: ['写真', '散歩'],
    body: '日の出前の港は、音が少なくて好きです。\n\n## 今日の一枚\n\n漁船が戻ってくる時間に合わせて、堤防の先で待ちました。\n',
  },
  {
    slug: 'film-camera',
    title: 'フィルムカメラを修理に出した',
    emoji: '📷',
    topics: ['写真'],
    body: 'シャッターが粘るようになったので、修理に出しました。\n\n戻ってくるまでの二週間は、スマホで撮ります。\n',
  },
];

export async function account(
  origin: string,
  user: Pick<DemoUser, 'email' | 'name'>,
): Promise<ApiClient> {
  const api = new ApiClient(origin);
  if (await api.signIn(user.email, PASSWORD)) return api;
  await api.signUp(user.email, PASSWORD, user.name);
  if (!(await api.signIn(user.email, PASSWORD))) throw new Error(`cannot sign in as ${user.email}`);
  return api;
}

async function waitForStatus(api: ApiClient, postId: string, status: string): Promise<void> {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    const { post } = await api.get<{ post: { status: string } }>(`/api/posts/${postId}`);
    if (post.status === status) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(
    `post ${postId} did not reach ${status} (is the local JOBS queue consumer running?)`,
  );
}

export async function publish(
  api: ApiClient,
  blogId: string,
  input: {
    slug: string;
    title: string;
    body: string;
    emoji?: string;
    topics?: string[];
    note?: string;
  },
): Promise<PostWithRevision> {
  const created = await api.post<PostWithRevision>('/api/posts', {
    blogId,
    slug: input.slug,
    title: input.title,
    bodyMd: input.body,
    frontmatter: { emoji: input.emoji ?? '📝', topics: input.topics ?? [] },
  });
  await api.post(`/api/posts/${created.post.id}/review`, {
    revisionId: created.revision.id,
    changeNote: input.note ?? '初版',
    changeKind: 'major',
  });
  await api.post(`/api/posts/${created.post.id}/approve`, {
    revisionId: created.revision.id,
    changeNote: input.note ?? '初版',
    changeKind: 'major',
  });
  await waitForStatus(api, created.post.id, 'published');
  return created;
}

export async function ensureBlog(
  api: ApiClient,
  input: {
    kind?: 'user' | 'org';
    handle: string;
    displayName: string;
    title: string;
    description: string;
  },
): Promise<string> {
  const { blogs } = await api.get<{
    blogs: Array<{ blog: { id: string }; actor: { handle: string } }>;
  }>('/api/blogs');
  const found = blogs.find((b) => b.actor.handle === input.handle);
  if (found) return found.blog.id;
  const created = await api.post<{ blog: { id: string } }>('/api/blogs', input);
  return created.blog.id;
}

/**
 * Seeds a fresh demo instance through the API: admin (first account), two writers with blogs and
 * posts in every state the scenes need, an org, an invite for the sign-up scene and the revision
 * display cap. Not idempotent across a reused state dir beyond accounts and blogs.
 */
export async function seed(origin: string, log: (s: string) => void): Promise<SeedResult> {
  const admin = await account(origin, USERS.admin);
  const me = await admin.get<{ user: { role?: string } }>('/api/me');
  if (me.user.role && me.user.role !== 'admin') {
    throw new Error('admin@example.com is not the instance admin: start from an empty state dir');
  }
  log('admin ready');

  // Writers are added while sign-up is open, then the instance goes back to invite-only.
  await admin.put('/api/admin/registration', { mode: 'open' });
  const sora = await account(origin, USERS.sora);
  const kai = await account(origin, USERS.kai);
  await account(origin, USERS.riku);
  await admin.put('/api/admin/registration', { mode: 'invite' });
  const invite = await admin.post<{ token: string; path: string }>('/api/admin/invites', {
    email: NEWCOMER.email,
    note: 'demo: sign-up scene',
    expiresInHours: 24 * 30,
  });
  log('accounts ready');

  await admin
    .put('/api/settings/revision-display', {
      cap: 'diff',
      default: 'history',
      showAiInvolvement: true,
    })
    .catch((e: Error) => log(`revision display settings skipped: ${e.message}`));
  // The demo server runs in queue mode: no grace period while seeding, a visible one for the scenes.
  await admin.put('/api/settings/instance', { publishGraceMinutes: 0 });
  await admin
    .put('/api/site', { name: 'mAIblog デモ', tagline: 'AI と推敲するブログ' })
    .catch((e: Error) => log(`site settings skipped: ${e.message}`));

  const soraBlog = await ensureBlog(sora, {
    handle: 'sora',
    displayName: USERS.sora.name,
    title: 'そらの技術メモ',
    description: 'Cloudflare と TypeScript の覚え書き',
  });
  const kaiBlog = await ensureBlog(kai, {
    handle: 'kai',
    displayName: USERS.kai.name,
    title: 'かいの写真日記',
    description: '港町の写真と、カメラの話',
  });
  const orgBlog = await ensureBlog(sora, {
    kind: 'org',
    handle: 'maiteam',
    displayName: 'mAIblog 開発チーム',
    title: 'mAIblog 開発ブログ',
    description: 'mAIblog の開発チームが書くブログです',
  });
  log('blogs ready');

  for (const p of KAI_POSTS) await publish(kai, kaiBlog, p);

  const markdown = await publish(sora, soraBlog, {
    slug: 'zenn-markdown',
    title: 'Zenn 互換 Markdown の書き方',
    emoji: '✍️',
    topics: ['markdown', 'zenn'],
    body: MARKDOWN,
  });

  const workers = await publish(sora, soraBlog, {
    slug: 'cloudflare-workers-blog',
    title: 'Cloudflare Workers で始めるブログ運用',
    emoji: '☁️',
    topics: ['cloudflare', 'workers'],
    body: WORKERS_V1,
  });
  const v2 = await sora.patch<{ revision: { id: string } }>(`/api/posts/${workers.post.id}`, {
    baseRevisionId: workers.revision.id,
    bodyMd: WORKERS_V2,
  });
  await sora.post(`/api/posts/${workers.post.id}/review`, {
    revisionId: v2.revision.id,
    note: '構成の表を足しました。確認をお願いします。',
    changeNote: '構成の表と Wrangler の項目を追加',
    changeKind: 'minor',
  });

  const r2 = await sora.post<PostWithRevision>('/api/posts', {
    blogId: soraBlog,
    slug: 'r2-images',
    title: 'R2 で画像を配信する',
    bodyMd: R2,
    frontmatter: { emoji: '🖼️', topics: ['cloudflare', 'r2'] },
  });
  await sora.post(`/api/posts/${r2.post.id}/review`, {
    revisionId: r2.revision.id,
    changeNote: '初版',
    changeKind: 'major',
  });

  const d1 = await sora.post<PostWithRevision>('/api/posts', {
    blogId: soraBlog,
    slug: 'd1-migrations',
    title: 'D1 のマイグレーションを安全に回す',
    bodyMd: D1,
    frontmatter: { emoji: '🗄️', topics: ['cloudflare', 'd1'] },
  });
  log('posts ready');

  // kai joins the org as an editor (invitation + acceptance).
  try {
    await sora.post(`/api/blogs/${orgBlog}/members`, { email: USERS.kai.email, role: 'editor' });
    const { invitations } = await kai.get<{ invitations: Array<{ invitation: { id: string } }> }>(
      '/api/org-invitations',
    );
    for (const { invitation } of invitations)
      await kai.post(`/api/org-invitations/${invitation.id}/accept`);
  } catch (e) {
    log(`org membership skipped: ${(e as Error).message}`);
  }
  log('org ready');

  await admin.put('/api/settings/instance', { publishGraceMinutes: GRACE_MINUTES });

  return {
    origin,
    inviteToken: invite.token,
    blogs: { sora: soraBlog, kai: kaiBlog, org: orgBlog },
    posts: {
      workers: { id: workers.post.id, slug: workers.post.slug },
      r2: { id: r2.post.id, slug: r2.post.slug },
      d1: { id: d1.post.id, slug: d1.post.slug },
      markdown: { id: markdown.post.id, slug: markdown.post.slug },
    },
  };
}

export async function login(origin: string, key: DemoUser['key']): Promise<ApiClient> {
  const api = new ApiClient(origin);
  if (!(await api.signIn(USERS[key].email, PASSWORD))) throw new Error(`cannot sign in as ${key}`);
  return api;
}
