import { respondWithObject } from '@fedify/fedify';
import { federation as fedifyMiddleware } from '@fedify/hono';
import { DomainError, isDomainError, requireBlogCapability } from '@m-ai-blog/core';
import type { PluginContext, PluginRequestEnv } from '@m-ai-blog/plugin-sdk';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { buildActor, buildArticle, isFederated } from './objects.ts';
import { registerSyndicationRoutes } from './routes-syndication.ts';
import { blockedRequest, matchesBlockList } from './remote.ts';
import { getApRuntime } from './runtime.ts';
import { PLUGIN_NAME, type ApSettings } from './settings.ts';

type Env = { Bindings: PluginRequestEnv };

const API = `/api/plugins/${PLUGIN_NAME}`;

const blogSettingsSchema = z.object({
  manuallyApprovesFollowers: z.boolean(),
  blocked: z.array(z.string().trim().min(1).max(500)).max(500),
});

const STATUS = {
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  invalid_state: 409,
  validation: 400,
  gone: 410,
  payload_too_large: 413,
  unsupported_media_type: 415,
  rate_limited: 429,
} as const;

const AP_ACCEPT = /application\/(activity\+json|ld\+json)/i;

/** A federation client asking for the ActivityPub form of a public page. */
export function wantsActivityJson(request: Request): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  const accept = request.headers.get('accept') ?? '';
  return AP_ACCEPT.test(accept) && !/text\/html/i.test(accept);
}

export async function createRoutes(plugin: PluginContext<ApSettings>) {
  const runtime = await getApRuntime(plugin);
  const { services } = plugin;
  const repo = services.context.repo;
  const app = new Hono<Env>();

  // Suspended servers are turned away before Fedify sees the request (design §7.6): no key of
  // theirs is fetched to verify a signature, and nothing of theirs is queued. 403 tells
  // well-behaved servers not to retry.
  app.use('*', async (c, next) => {
    if (await blockedRequest(runtime.data, c.req.raw)) {
      return c.json({ error: 'forbidden', message: 'this server is blocked' }, 403);
    }
    await next();
  });

  app.onError((error, c) => {
    if (isDomainError(error)) {
      return c.json(
        {
          error: error.code,
          message: error.message,
          ...(error.details && { details: error.details }),
        },
        STATUS[error.code],
      );
    }
    console.error('activitypub route failed', error);
    return c.json({ error: 'internal_error' }, 500);
  });

  const sessionOf = async (c: Context<Env>) => {
    const principal = await c.env.principal();
    if (!principal) throw new DomainError('forbidden', 'sign in first', { reason: 'unauthorized' });
    if (principal.via !== 'session') {
      throw new DomainError('forbidden', 'a web session is required', {
        reason: 'session_required',
      });
    }
    return principal;
  };

  const managedBlog = async (c: Context<Env>, blogId: string) => {
    const principal = await sessionOf(c);
    const blog = await repo.getBlog(blogId);
    if (!blog) throw new DomainError('not_found', 'blog not found');
    await requireBlogCapability(repo, blog, principal, 'manage');
    return blog;
  };

  const managedFollower = async (c: Context<Env>) => {
    const follower = await runtime.store.getFollower(c.req.param('id') ?? '');
    if (!follower) throw new DomainError('not_found', 'follower not found');
    const blog = await repo.getBlogByActorId(follower.actorId);
    if (!blog) throw new DomainError('not_found', 'blog not found');
    await managedBlog(c, blog.id);
    return follower;
  };

  // ---- plugin API: per-blog federation settings and follower moderation ----
  app.get(`${API}/blogs/:blogId/settings`, async (c) => {
    const blog = await managedBlog(c, c.req.param('blogId'));
    return c.json(await runtime.store.getBlogSettings(blog.actorId));
  });

  app.put(`${API}/blogs/:blogId/settings`, async (c) => {
    const blog = await managedBlog(c, c.req.param('blogId'));
    const parsed = blogSettingsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      throw new DomainError('validation', 'invalid settings', {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    await runtime.store.setBlogSettings(blog.actorId, parsed.data);
    // Blocking also removes existing followers that match (they are told with a Reject).
    const blocked = parsed.data.blocked;
    const removedFollowers =
      blocked.length > 0
        ? await runtime.removeFollowersMatching(
            blog.actorId,
            (uri) => matchesBlockList(uri, blocked),
            { notify: true },
          )
        : 0;
    return c.json({ ...(await runtime.store.getBlogSettings(blog.actorId)), removedFollowers });
  });

  app.post(`${API}/followers/:id/approve`, async (c) => {
    const follower = await managedFollower(c);
    await runtime.approveFollower(follower.id);
    return c.json({ status: 'accepted' });
  });

  app.delete(`${API}/followers/:id`, async (c) => {
    const follower = await managedFollower(c);
    await runtime.removeFollower(follower.id);
    return c.body(null, 204);
  });

  // Like / boost counts of a published post (public).
  app.get(`${API}/posts/:postId/reactions`, async (c) => {
    const post = await repo.getPost(c.req.param('postId'));
    if (!post || post.deletedAt || !post.publishedRevisionId) {
      throw new DomainError('not_found', 'post not found');
    }
    return c.json(await runtime.store.countReactions(post.id));
  });

  registerSyndicationRoutes(app, runtime, sessionOf);

  // ---- content negotiation: /@handle and /@handle/slug as ActivityPub objects ----
  const negotiated = async (c: Context<Env>) => {
    if (!wantsActivityJson(c.req.raw)) return c.notFound();
    const handle = (c.req.param('handle') ?? '').slice(1);
    const slug = c.req.param('slug');
    const actor = await repo.findActorByHandle(handle);
    if (!actor) return c.notFound();
    const ctx = runtime.federation.createContext(c.req.raw, runtime.data);
    let object;
    if (slug === undefined) {
      object = await buildActor(ctx, actor.id);
    } else {
      const blog = await repo.getBlogByActorId(actor.id);
      const post = blog ? await repo.getPostBySlug(blog.id, slug) : null;
      // Not before delivery: the page is public, its ActivityPub form waits for the grace period.
      const revision =
        post && isFederated(post) && post.publishedRevisionId
          ? await repo.getRevision(post.publishedRevisionId)
          : null;
      object = post && revision ? await buildArticle(ctx, { post, revision, actor }) : null;
    }
    if (!object) return c.notFound();
    const response = await respondWithObject(object, { contextLoader: ctx.contextLoader });
    response.headers.set('Vary', 'Accept');
    return response;
  };
  app.get('/:handle{@[^/]+}', negotiated);
  app.get('/:handle{@[^/]+}/:slug', negotiated);

  // ---- everything else: actors, inboxes, collections, WebFinger, NodeInfo ----
  app.use(
    '*',
    fedifyMiddleware(runtime.federation, () => runtime.data),
  );

  return app;
}
