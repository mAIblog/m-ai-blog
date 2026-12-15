// Per-post / per-blog OGP images. Rendering lives in the separate OGP Worker (apps/ogp), reached
// through the OGP service binding so this Worker's bundle stays free of satori and resvg. Without
// the binding (or when it fails) everything falls back to the site-wide OGP image.
import type { Id, Services } from '@m-ai-blog/core';
import { Hono, type Context } from 'hono';
import type { ServerEnv } from './env.ts';
import type { AppEnv } from './types.ts';

export type OgpTheme = 'light' | 'night';

/** Body of POST /render on the OGP Worker (apps/ogp/src/protocol.ts). */
export interface OgpRenderRequest {
  id: Id;
  version: string;
  theme: OgpTheme;
  warm?: boolean;
  card:
    | {
        kind: 'post';
        title: string;
        blogName: string;
        handle: string;
        date: string | null;
        emoji: string | null;
        topics: string[];
      }
    | {
        kind: 'blog';
        title: string;
        description: string | null;
        handle: string;
        since: string | null;
      };
}

const SITE_OGP_DEFAULT = '/brand/ogp.png';
/** Browser / crawler cache of an image. */
const BROWSER_CACHE_SECONDS = 10 * 60;
/** Edge cache (Cache API) lifetime; the R2 copy behind it is permanent until unpublish. */
const EDGE_CACHE_SECONDS = 24 * 60 * 60;
const CACHE_ORIGIN = 'https://ogp-cache.internal';
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const RENDER_URL = 'https://ogp.internal/render';

export const postOgImagePath = (postId: Id, revisionId: Id): string =>
  `/og/${encodeURIComponent(postId)}.png?v=${encodeURIComponent(revisionId)}`;

export const blogOgImagePath = (blogId: Id, version: string): string =>
  `/og/blog/${encodeURIComponent(blogId)}.png?v=${encodeURIComponent(version)}`;

const dateFormat = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: 'Asia/Tokyo',
});

/** 2026.12.14 (Asia/Tokyo, like the dates on the site). */
export const ogpDate = (date: Date | null): string | null =>
  date ? dateFormat.format(date).replaceAll('-', '.') : null;

/** Sites with a dark-only theme (e.g. the built-in Night) get the night palette. */
export async function ogpTheme(services: Services): Promise<OgpTheme> {
  const theme = await services.themes.active();
  return theme.manifest.scheme === 'dark-only' ? 'night' : 'light';
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Eye-catch emoji and topics from Zenn-style frontmatter. */
export function frontmatterCard(frontmatter: unknown): { emoji: string | null; topics: string[] } {
  const fm = record(frontmatter);
  const emoji =
    typeof fm.emoji === 'string' && fm.emoji.trim() !== '' && fm.emoji.trim().length <= 32
      ? fm.emoji.trim()
      : null;
  const topics = Array.isArray(fm.topics)
    ? fm.topics.filter((t): t is string => typeof t === 'string' && t.trim() !== '').slice(0, 3)
    : [];
  return { emoji, topics };
}

/** @handle@host of the instance (BETTER_AUTH_URL), or @handle without one. */
function fullHandle(env: ServerEnv, handle: string): string {
  try {
    return env.BETTER_AUTH_URL ? `@${handle}@${new URL(env.BETTER_AUTH_URL).host}` : `@${handle}`;
  } catch {
    return `@${handle}`;
  }
}

async function blogTitle(services: Services, blogId: Id, fallback: string): Promise<string> {
  try {
    return (await services.site.getBlogAppearance(blogId)).title || fallback;
  } catch {
    return fallback;
  }
}

/** The render request of a published post's image, or null when the post is not public. */
export async function postOgpRequest(
  services: Services,
  env: ServerEnv,
  postId: Id,
): Promise<OgpRenderRequest | null> {
  const { repo } = services.context;
  const post = await repo.getPost(postId);
  if (!post || post.deletedAt || !post.publishedRevisionId) return null;
  const [revision, blog, theme] = await Promise.all([
    repo.getRevision(post.publishedRevisionId),
    repo.getBlog(post.blogId),
    ogpTheme(services),
  ]);
  if (!revision || !blog) return null;
  const actor = await repo.getActor(blog.actorId);
  return {
    id: post.id,
    version: revision.id,
    theme,
    card: {
      kind: 'post',
      title: revision.title,
      blogName: await blogTitle(services, blog.id, blog.title),
      handle: actor ? fullHandle(env, actor.handle) : '',
      date: ogpDate(post.publishedAt),
      ...frontmatterCard(revision.frontmatterJson),
    },
  };
}

async function shortHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

/**
 * The render request of a blog's image (name and description). Its version is a hash of what is
 * drawn, so editing the blog or switching the theme gives a new URL.
 */
export async function blogOgpRequest(
  services: Services,
  env: ServerEnv,
  blogId: Id,
): Promise<OgpRenderRequest | null> {
  const { repo } = services.context;
  const blog = await repo.getBlog(blogId);
  if (!blog) return null;
  const [actor, theme, title] = await Promise.all([
    repo.getActor(blog.actorId),
    ogpTheme(services),
    blogTitle(services, blog.id, blog.title),
  ]);
  if (!actor) return null;
  const card = {
    kind: 'blog' as const,
    title,
    description: blog.description ?? actor.summary,
    handle: fullHandle(env, actor.handle),
    since: ogpDate(blog.createdAt),
  };
  return { id: blog.id, version: await shortHash(JSON.stringify([card, theme])), theme, card };
}

/** og:image path of a post page, or null to keep the site-wide image (no OGP Worker). */
export const postOgImage = (env: ServerEnv, postId: Id, revisionId: Id | null): string | null =>
  env.OGP && revisionId ? postOgImagePath(postId, revisionId) : null;

/** og:image path of a blog's front page, or null to keep the site-wide image. */
export async function blogOgImage(
  services: Services,
  env: ServerEnv,
  blogId: Id,
): Promise<string | null> {
  if (!env.OGP) return null;
  const request = await blogOgpRequest(services, env, blogId);
  return request ? blogOgImagePath(blogId, request.version) : null;
}

/** Asks the OGP Worker for the PNG; null on any failure (the caller falls back). */
async function fetchImage(ogp: Fetcher, request: OgpRenderRequest): Promise<Response | null> {
  try {
    const res = await ogp.fetch(RENDER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (res.ok && res.headers.get('Content-Type') === 'image/png') return res;
    console.error(`ogp worker answered ${res.status}`);
    await res.body?.cancel();
  } catch (error) {
    console.error('ogp worker unreachable', error);
  }
  return null;
}

const edgeCache = (): Cache | null =>
  typeof caches === 'undefined' ? null : (caches as unknown as { default: Cache }).default;

function waitUntil(c: Context<AppEnv>, promise: Promise<unknown>): void {
  try {
    c.executionCtx.waitUntil(promise);
  } catch {
    void promise.catch(() => undefined); // no execution context (tests)
  }
}

/**
 * Key of an image in the Cache API: one internal URL per image version, independent of the Host
 * the request came in on, so the publish / unpublish hooks can purge it.
 */
export const ogpCacheKey = (kind: 'post' | 'blog', id: Id, version: string): string =>
  `${CACHE_ORIGIN}${kind === 'post' ? postOgImagePath(id, version) : blogOgImagePath(id, version)}`;

/**
 * The version an image may be served at right now, from one cheap lookup: the published revision
 * of a post that is still public, or true for an existing blog (its version is checked on a miss).
 * null: the post / blog is not public (any cached copy must not be served).
 */
async function currentVersion(
  services: Services,
  kind: 'post' | 'blog',
  id: Id,
): Promise<string | true | null> {
  const { repo } = services.context;
  if (kind === 'blog') return (await repo.getBlog(id)) ? true : null;
  const post = await repo.getPost(id);
  return post && !post.deletedAt && post.publishedRevisionId ? post.publishedRevisionId : null;
}

async function serveImage(c: Context<AppEnv>, kind: 'post' | 'blog'): Promise<Response> {
  const match = /^([^/]+)\.png$/.exec(c.req.param('file') ?? '');
  const id = match?.[1];
  if (!id || !ID.test(id)) return c.json({ error: 'not_found' }, 404);
  const services = c.var.services;
  const version = c.req.query('v') ?? '';

  // Checked before the cache: an unpublished or deleted post never serves a cached image.
  const current = await currentVersion(services, kind, id);
  if (current === null) return c.json({ error: 'not_found' }, 404);

  const cache = edgeCache();
  const cacheKey = new Request(ogpCacheKey(kind, id, version), { method: 'GET' });
  if (current === true || current === version) {
    const cached = await cache?.match(cacheKey);
    if (cached) return cached;
  }

  const fallback = async () => {
    const site = await services.site.getSite();
    c.header('Cache-Control', 'no-store');
    return c.redirect(site.ogpUrl ?? SITE_OGP_DEFAULT, 302);
  };
  const request =
    kind === 'post'
      ? await postOgpRequest(services, c.env, id)
      : await blogOgpRequest(services, c.env, id);
  if (!request) return c.json({ error: 'not_found' }, 404);
  if (!c.env.OGP) return fallback();

  // A stale ?v= (older revision) points at the current image instead of rendering the old one.
  if (version !== request.version) {
    c.header('Cache-Control', 'public, max-age=300');
    return c.redirect(
      kind === 'post' ? postOgImagePath(id, request.version) : blogOgImagePath(id, request.version),
      302,
    );
  }

  const image = await fetchImage(c.env.OGP, request);
  if (!image) return fallback();
  const response = new Response(image.body, {
    headers: {
      'Content-Type': 'image/png',
      // Short for browsers and crawlers; the edge copy lives longer and is purged on unpublish.
      'Cache-Control': `public, max-age=${BROWSER_CACHE_SECONDS}, s-maxage=${EDGE_CACHE_SECONDS}`,
      'X-Content-Type-Options': 'nosniff',
    },
  });
  if (cache) waitUntil(c, cache.put(cacheKey, response.clone()));
  return response;
}

/**
 * Drops a post's images from the Cache API: every revision under the internal key, and the public
 * URLs (with and without ?v=) on the canonical origin. The Cache API is per data center, so other
 * locations rely on the published-revision check in serveImage.
 */
export async function purgePostImages(
  services: Services,
  env: ServerEnv,
  postId: Id,
): Promise<void> {
  const cache = edgeCache();
  if (!cache) return;
  const revisions = await services.context.repo.listRevisions(postId);
  const keys = revisions.map((r) => ogpCacheKey('post', postId, r.id));
  const origin = canonicalOrigin(env);
  if (origin) {
    keys.push(`${origin}/og/${encodeURIComponent(postId)}.png`);
    for (const r of revisions) keys.push(`${origin}${postOgImagePath(postId, r.id)}`);
  }
  await Promise.all(keys.map((key) => cache.delete(key)));
}

function canonicalOrigin(env: ServerEnv): string | null {
  try {
    return env.BETTER_AUTH_URL ? new URL(env.BETTER_AUTH_URL).origin : null;
  } catch {
    return null;
  }
}

/** GET /og/{postId}.png?v={revisionId} and /og/blog/{blogId}.png?v={hash}. */
export const ogpRoutes = new Hono<AppEnv>()
  .get('/blog/:file', (c) => serveImage(c, 'blog'))
  .get('/:file', (c) => serveImage(c, 'post'));

/**
 * Generates a post's image when it is published or republished, and drops a post's images when it
 * leaves the site. The OGP Worker answers at once and renders in its own waitUntil.
 */
export function attachOgpHooks(services: Services, env: ServerEnv): void {
  const ogp = env.OGP;
  if (!ogp) return;
  const warm = async ({ post }: { post: { id: Id } }) => {
    const request = await postOgpRequest(services, env, post.id);
    if (!request) return;
    const res = await ogp.fetch(RENDER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request, warm: true }),
    });
    await res.body?.cancel();
  };
  const { hooks } = services.context;
  hooks.on('post:afterPublish', warm);
  hooks.on('post:afterUpdate', warm);
  // Unpublished or deleted: drop the edge copies and the R2 images.
  hooks.on('post:afterDelete', async ({ post }) => {
    await purgePostImages(services, env, post.id).catch((error: unknown) =>
      console.error('ogp cache purge failed', error),
    );
    const res = await ogp.fetch(`https://ogp.internal/posts/${encodeURIComponent(post.id)}`, {
      method: 'DELETE',
    });
    await res.body?.cancel();
  });
}
