import { DomainError, REACTION_EMOJIS } from '@m-ai-blog/core';
import { Hono } from 'hono';
import { z } from 'zod';
import { isPublicDeployment } from '../deployment.ts';
import { parseJson } from '../http.ts';
import { principalOf, requirePrincipal, requireWebSession } from '../middleware/principal.ts';
import { requireSameOrigin } from '../middleware/same-origin.ts';
import type { AppEnv } from '../types.ts';

/** Per-user burst limit of reaction changes (keep in sync with REACTION_LIMITER in wrangler.jsonc). */
export const REACTION_BURST_LIMIT = { limit: 30, period: 60 } as const;

const reactionSchema = z.object({
  emoji: z.enum(REACTION_EMOJIS),
  reacted: z.boolean(),
});

const reactionSettingsSchema = z.object({ enabled: z.boolean().optional() });

let warnedNoLimiter = false;

/**
 * /api/reactions: counts of a post (public; the signed-in viewer also gets their own choices)
 * and adding / removing the viewer's reaction (web sessions only).
 */
export const reactionRoutes = new Hono<AppEnv>()
  .get('/posts/:postId', async (c) => {
    const principal = c.get('principal');
    return c.json(
      await c.var.services.reactions.summary(c.req.param('postId'), principal?.userId ?? null),
    );
  })
  .put('/posts/:postId', requireWebSession(), requireSameOrigin(), async (c) => {
    const principal = principalOf(c);
    const limiter = c.env?.REACTION_LIMITER;
    if (limiter) {
      const { success } = await limiter.limit({ key: `reaction:${principal.userId}` });
      if (!success) {
        throw new DomainError('rate_limited', 'too many reactions in a short time', {
          reason: 'reaction_burst_limit',
          retry_after: REACTION_BURST_LIMIT.period,
        });
      }
    } else if (!warnedNoLimiter && isPublicDeployment(c.env?.BETTER_AUTH_URL)) {
      warnedNoLimiter = true;
      console.warn('REACTION_LIMITER is not bound: reactions only have the hourly limit');
    }
    const input = await parseJson(c, reactionSchema);
    return c.json(
      await c.var.services.reactions.setReaction(
        principal,
        c.req.param('postId'),
        input.emoji,
        input.reacted,
      ),
    );
  });

/** GET / PUT /api/blogs/:id/reactions: the blog's switch (managers change it, web session). */
export const blogReactionRoutes = new Hono<AppEnv>()
  .get('/:id/reactions', requirePrincipal(), async (c) =>
    c.json(await c.var.services.reactions.getBlogSettings(principalOf(c), c.req.param('id'))),
  )
  .put('/:id/reactions', requireWebSession(), requireSameOrigin(), async (c) => {
    const input = await parseJson(c, reactionSettingsSchema);
    return c.json(
      await c.var.services.reactions.updateBlogSettings(principalOf(c), c.req.param('id'), input),
    );
  });
