// A second local instance ("the server next door", port 3001) for the cross-server scenes:
// listing an article in an org on another server and delegating edits to that org.
import { ApiClient } from './lib/api.ts';
import { account, ensureBlog, GRACE_MINUTES, login, PASSWORD, publish } from './seed.ts';

export const PEER_PORT = 3001;
export const PEER_ADMIN = { email: 'ren@example.com', name: '蓮見れん' };
export const PEER_ORG = 'cloudclub';

export interface PeerSeed {
  origin: string;
  blogs: { ren: string; org: string };
  /** sora's post on the main instance that is offered to, and delegated to, the peer org. */
  post: { id: string; slug: string };
}

const EDGE_CACHE = `Workers の Cache API を使うと、生成したページをエッジに置いておけます。

## 使いどころ

- 更新の少ない記事ページ
- 画像のサムネイル

## 注意

公開や更新のたびに、キャッシュを消す処理を忘れずに入れます。
`;

export async function peerLogin(origin: string): Promise<ApiClient> {
  const api = new ApiClient(origin);
  if (!(await api.signIn(PEER_ADMIN.email, PASSWORD)))
    throw new Error('cannot sign in on the peer');
  return api;
}

/** Seeds the peer (admin + personal blog + org with one post) and sora's post on the main instance. */
export async function seedPeer(
  peerOrigin: string,
  mainOrigin: string,
  soraBlog: string,
  log: (s: string) => void,
): Promise<PeerSeed> {
  const ren = await account(peerOrigin, PEER_ADMIN);
  await ren.put('/api/settings/instance', { publishGraceMinutes: 0 });
  await ren
    .put('/api/site', { name: 'となりの mAIblog', tagline: 'クラウド勉強会のサーバー' })
    .catch((e: Error) => log(`peer site settings skipped: ${e.message}`));
  const renBlog = await ensureBlog(ren, {
    handle: 'ren',
    displayName: PEER_ADMIN.name,
    title: 'れんの開発ノート',
    description: '勉強会の準備メモ',
  });
  const org = await ensureBlog(ren, {
    kind: 'org',
    handle: PEER_ORG,
    displayName: 'クラウド勉強会',
    title: 'クラウド勉強会',
    description: '毎月集まって、クラウドの話をする会です',
  });
  await publish(ren, org, {
    slug: 'december-meetup',
    title: '12 月の勉強会のふりかえり',
    emoji: '🗓️',
    topics: ['勉強会'],
    body: '今月は Workers と D1 の話題が中心でした。\n\n## 次回\n\nキャッシュの使い方を持ち寄ります。\n',
  });
  log('peer ready');

  // The main instance publishes with a grace period for its own scenes: lift it for this post.
  const admin = await login(mainOrigin, 'admin');
  const sora = await login(mainOrigin, 'sora');
  await admin.put('/api/settings/instance', { publishGraceMinutes: 0 });
  try {
    const post = await publish(sora, soraBlog, {
      slug: 'edge-cache',
      title: 'エッジでキャッシュを効かせる',
      emoji: '⚡',
      topics: ['cloudflare', 'workers'],
      body: EDGE_CACHE,
    });
    return {
      origin: peerOrigin,
      blogs: { ren: renBlog, org },
      post: { id: post.post.id, slug: post.post.slug },
    };
  } finally {
    await admin.put('/api/settings/instance', { publishGraceMinutes: GRACE_MINUTES });
  }
}
