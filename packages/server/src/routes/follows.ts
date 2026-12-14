import { Hono } from 'hono';
import { z } from 'zod';
import { parseJson } from '../http.ts';
import { principalOf, requireWebSession } from '../middleware/principal.ts';
import { publicOrigin } from '../oauth/provider.ts';
import type { AppEnv } from '../types.ts';

const followSchema = z.union([
  z.object({ blogId: z.string().min(1).max(64) }),
  // handle, @handle, @user@host or a profile / actor URL
  z.object({ target: z.string().trim().min(1).max(500) }),
]);

/** /api/follows: what the signed-in user follows. Web sessions only. */
export const followRoutes = new Hono<AppEnv>()
  .use(requireWebSession())
  .get('/', async (c) => {
    const { follows } = c.var.services;
    return c.json({
      following: await follows.listFollowing(principalOf(c)),
      federation: follows.federationEnabled,
    });
  })
  .post('/', async (c) => {
    const input = await parseJson(c, followSchema);
    const { follows } = c.var.services;
    const principal = principalOf(c);
    const follow =
      'blogId' in input
        ? await follows.followLocal(principal, input.blogId)
        : await follows.follow(principal, input.target, publicOrigin(c.env, c.req.url));
    return c.json({ follow }, 201);
  })
  .delete('/:id', async (c) => {
    await c.var.services.follows.unfollow(principalOf(c), c.req.param('id'));
    return c.body(null, 204);
  });

/** /api/me/*: the "my page" read models. */
export const myPageRoutes = new Hono<AppEnv>()
  .use(requireWebSession())
  .get('/timeline', async (c) => {
    const limit = Number(c.req.query('limit') ?? '30');
    const items = await c.var.services.follows.timeline(principalOf(c), {
      limit: Number.isFinite(limit) ? limit : 30,
    });
    return c.json({ items });
  })
  .get('/followers', async (c) =>
    c.json({ blogs: await c.var.services.follows.listFollowers(principalOf(c)) }),
  );
