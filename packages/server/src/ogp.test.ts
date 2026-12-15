import type { Principal } from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createApp } from './app.ts';
import type { ServerEnv } from './env.ts';
import {
  attachOgpHooks,
  blogOgImage,
  frontmatterCard,
  ogpCacheKey,
  ogpDate,
  postOgImage,
  postOgpRequest,
  type OgpRenderRequest,
} from './ogp.ts';
import { createHarness, type Harness } from './testing.ts';

let h: Harness;
let alice: Principal;
let admin: Principal;

beforeEach(() => {
  h = createHarness();
  alice = h.addUser('alice');
  admin = h.addUser('admin', 'admin');
});

afterEach(() => h.database.close());

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

interface Call {
  url: string;
  method: string;
  body: OgpRenderRequest | null;
}

/** Stand-in for the OGP service binding. */
function fakeOgp(
  respond: () => Response = () => new Response(PNG, { headers: { 'Content-Type': 'image/png' } }),
) {
  const calls: Call[] = [];
  const binding = {
    fetch: async (input: string, init: RequestInit = {}) => {
      calls.push({
        url: input,
        method: init.method ?? 'GET',
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as OgpRenderRequest) : null,
      });
      return respond();
    },
  } as unknown as Fetcher;
  return { binding, calls };
}

async function publishedPost(frontmatter?: unknown) {
  const { blog } = await h.services.blogs.createUserBlog(alice, {
    handle: 'alice',
    displayName: 'Alice',
    title: "Alice's blog",
  });
  const { post, revision } = await h.services.posts.createDraft(alice, {
    blogId: blog.id,
    slug: 'hello',
    title: 'こんにちは 世界',
    bodyMd: 'body',
    frontmatter,
  });
  await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
  await h.services.posts.approve(alice, post.id, { revisionId: revision.id });
  return { blog, post, revision };
}

function appWith(env: Partial<ServerEnv>) {
  const app = createApp({ services: () => h.services });
  return (path: string) => app.request(path, {}, env as ServerEnv);
}

describe('post card', () => {
  it('describes the published revision with emoji, three topics and a Tokyo date', async () => {
    const { post, revision } = await publishedPost({
      emoji: '🤖',
      topics: ['ai', 'writing', 'review', 'agents'],
    });
    const env = { BETTER_AUTH_URL: 'https://blog.example' } as ServerEnv;
    const request = await postOgpRequest(h.services, env, post.id);
    expect(request).toMatchObject({
      id: post.id,
      version: revision.id,
      theme: 'light',
      card: {
        kind: 'post',
        title: 'こんにちは 世界',
        blogName: "Alice's blog",
        handle: '@alice@blog.example',
        emoji: '🤖',
        topics: ['ai', 'writing', 'review'],
      },
    });
    expect(ogpDate(new Date('2026-12-14T15:30:00Z'))).toBe('2026.12.15');
  });

  it('uses the night palette with a dark-only site theme', async () => {
    const { post } = await publishedPost();
    await h.services.themes.activate(admin, 'night');
    expect((await postOgpRequest(h.services, {} as ServerEnv, post.id))?.theme).toBe('night');
  });

  it('ignores malformed frontmatter', () => {
    expect(frontmatterCard({ emoji: 3, topics: 'x' })).toEqual({ emoji: null, topics: [] });
    expect(frontmatterCard(null)).toEqual({ emoji: null, topics: [] });
  });
});

describe('og:image paths', () => {
  it('points at /og/{postId}.png?v={revisionId} only when the OGP Worker is bound', async () => {
    const { post, revision, blog } = await publishedPost();
    const { binding } = fakeOgp();
    expect(postOgImage({ OGP: binding } as ServerEnv, post.id, revision.id)).toBe(
      `/og/${post.id}.png?v=${revision.id}`,
    );
    expect(postOgImage({} as ServerEnv, post.id, revision.id)).toBeNull();
    expect(await blogOgImage(h.services, {} as ServerEnv, blog.id)).toBeNull();
    const blogImage = await blogOgImage(h.services, { OGP: binding } as ServerEnv, blog.id);
    expect(blogImage).toMatch(new RegExp(`^/og/blog/${blog.id}\\.png\\?v=[0-9a-f]{16}$`));
  });
});

describe('GET /og', () => {
  it('serves the PNG from the OGP Worker', async () => {
    const { post, revision } = await publishedPost();
    const ogp = fakeOgp();
    const res = await appWith({ OGP: ogp.binding })(`/og/${post.id}.png?v=${revision.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=600, s-maxage=86400');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect(ogp.calls).toHaveLength(1);
    expect(ogp.calls[0]).toMatchObject({
      method: 'POST',
      body: { id: post.id, version: revision.id },
    });
  });

  it('falls back to the site-wide image without the binding or when the worker fails', async () => {
    const { post, revision } = await publishedPost();
    const path = `/og/${post.id}.png?v=${revision.id}`;

    const unbound = await appWith({})(path);
    expect(unbound.status).toBe(302);
    expect(unbound.headers.get('Location')).toBe('/brand/ogp.png');

    const failing = fakeOgp(() => Response.json({ error: 'render_failed' }, { status: 500 }));
    const broken = await appWith({ OGP: failing.binding })(path);
    expect(broken.status).toBe(302);
    expect(broken.headers.get('Location')).toBe('/brand/ogp.png');
    expect(broken.headers.get('Cache-Control')).toBe('no-store');

    const throwing = fakeOgp(() => {
      throw new Error('not connected');
    });
    expect((await appWith({ OGP: throwing.binding })(path)).status).toBe(302);
  });

  it('redirects a stale ?v= to the current revision and 404s unknown posts', async () => {
    const { post, revision } = await publishedPost();
    const ogp = fakeOgp();
    const request = appWith({ OGP: ogp.binding });
    const stale = await request(`/og/${post.id}.png?v=old`);
    expect(stale.status).toBe(302);
    expect(stale.headers.get('Location')).toBe(`/og/${post.id}.png?v=${revision.id}`);
    expect((await request('/og/missing.png?v=x')).status).toBe(404);
    expect((await request('/og/..%2Fx.png')).status).toBe(404);
    expect(ogp.calls).toHaveLength(0);
  });

  it('serves blog images', async () => {
    const { blog } = await publishedPost();
    const ogp = fakeOgp();
    const path = await blogOgImage(h.services, { OGP: ogp.binding } as ServerEnv, blog.id);
    const res = await appWith({ OGP: ogp.binding })(path!);
    expect(res.status).toBe(200);
    expect(ogp.calls[0]?.body).toMatchObject({
      id: blog.id,
      card: { kind: 'blog', title: "Alice's blog", handle: '@alice' },
    });
  });
});

describe('publish hooks', () => {
  it('warms the image on publish and drops the images on unpublish', async () => {
    const ogp = fakeOgp(() => new Response(null, { status: 202 }));
    attachOgpHooks(h.services, { OGP: ogp.binding } as ServerEnv);
    const { post, revision } = await publishedPost();
    expect(ogp.calls).toHaveLength(1);
    expect(ogp.calls[0]?.body).toMatchObject({ id: post.id, version: revision.id, warm: true });

    await h.services.posts.unpublish(alice, post.id);
    expect(ogp.calls.at(-1)).toMatchObject({
      method: 'DELETE',
      url: `https://ogp.internal/posts/${post.id}`,
    });
  });

  it('does nothing without the binding', () => {
    expect(() => attachOgpHooks(h.services, {} as ServerEnv)).not.toThrow();
  });
});

/** In-memory stand-in for caches.default (keys are URLs). */
class MemoryCache {
  readonly entries = new Map<string, Response>();
  readonly deleted: string[] = [];
  async match(request: Request | string) {
    const key = typeof request === 'string' ? request : request.url;
    return this.entries.get(key)?.clone();
  }
  async put(request: Request | string, response: Response) {
    this.entries.set(typeof request === 'string' ? request : request.url, response);
  }
  async delete(request: Request | string) {
    const key = typeof request === 'string' ? request : request.url;
    this.deleted.push(key);
    return this.entries.delete(key);
  }
}

describe('edge cache', () => {
  let cache: MemoryCache;
  beforeEach(() => {
    cache = new MemoryCache();
    vi.stubGlobal('caches', { default: cache });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('serves the cached copy only while the revision is still the published one', async () => {
    const { post, revision } = await publishedPost();
    const ogp = fakeOgp();
    const request = appWith({ OGP: ogp.binding });
    const path = `/og/${post.id}.png?v=${revision.id}`;
    expect((await request(path)).status).toBe(200);
    await Promise.resolve();
    expect(cache.entries.has(ogpCacheKey('post', post.id, revision.id))).toBe(true);
    expect((await request(path)).status).toBe(200);
    expect(ogp.calls).toHaveLength(1); // second answer came from the cache

    await h.services.posts.unpublish(alice, post.id);
    expect(cache.entries.size).toBe(1); // no hooks attached here: the entry is still there
    const after = await request(path);
    expect(after.status).toBe(404);
    expect(ogp.calls).toHaveLength(1);
  });

  it('purges the cached images and the R2 copies when a post is unpublished', async () => {
    const ogp = fakeOgp();
    const env = { OGP: ogp.binding, BETTER_AUTH_URL: 'https://blog.example' } as ServerEnv;
    attachOgpHooks(h.services, env);
    const { post, revision } = await publishedPost();
    const key = ogpCacheKey('post', post.id, revision.id);
    await cache.put(key, new Response(PNG));

    await h.services.posts.unpublish(alice, post.id);
    expect(cache.entries.has(key)).toBe(false);
    expect(cache.deleted).toEqual(
      expect.arrayContaining([
        key,
        `https://blog.example/og/${post.id}.png`,
        `https://blog.example/og/${post.id}.png?v=${revision.id}`,
      ]),
    );
    expect(ogp.calls.at(-1)).toMatchObject({ method: 'DELETE' });
  });
});
