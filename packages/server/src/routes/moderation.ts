import { REPORT_REASONS } from '@m-ai-blog/core';
import { Hono } from 'hono';
import { z } from 'zod';
import { parseJson, parseQuery } from '../http.ts';
import { principalOf, requireWebSession } from '../middleware/principal.ts';
import { requireSameOrigin } from '../middleware/same-origin.ts';
import { publicOrigin } from '../oauth/provider.ts';
import type { AppEnv } from '../types.ts';

const idSchema = z.string().min(1).max(64);

const blockSchema = z.union([
  z.object({ remoteActorId: idSchema }),
  // @user@host, an account URL or a host name
  z.object({ target: z.string().trim().min(1).max(500) }),
]);

const reportSchema = z.object({
  target: z.discriminatedUnion('type', [
    z.object({ type: z.literal('post'), postId: idSchema }),
    z.object({ type: z.literal('remote_actor'), remoteActorId: idSchema }),
    z.object({ type: z.literal('remote_object'), inboxItemId: idSchema }),
  ]),
  reason: z.enum(REPORT_REASONS),
  comment: z.string().max(1000).nullable().optional(),
});

/** /api/moderation: the signed-in user's blocks and reports (web sessions only). */
export const moderationRoutes = new Hono<AppEnv>()
  .use(requireWebSession())
  .use(requireSameOrigin())
  .get('/blocks', async (c) =>
    c.json({ blocks: await c.var.services.moderation.listBlocks(principalOf(c)) }),
  )
  .post('/blocks', async (c) => {
    const input = await parseJson(c, blockSchema);
    const block = await c.var.services.moderation.block(principalOf(c), input, {
      origin: publicOrigin(c.env ?? {}, c.req.url),
    });
    return c.json({ block }, 201);
  })
  .delete('/blocks/:id', async (c) => {
    await c.var.services.moderation.unblock(principalOf(c), c.req.param('id'));
    return c.body(null, 204);
  })
  .post('/reports', async (c) => {
    const input = await parseJson(c, reportSchema);
    const receipt = await c.var.services.moderation.report(principalOf(c), {
      target: input.target,
      reason: input.reason,
      comment: input.comment ?? null,
    });
    return c.json({ report: receipt }, receipt.created ? 201 : 200);
  });

const reportListQuery = z.object({
  status: z.enum(['open', 'resolved', 'dismissed']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const resolveSchema = z.object({
  action: z.enum(['resolve', 'dismiss', 'unpublish_post', 'suspend_user', 'block_domain']),
  note: z.string().max(1000).nullable().optional(),
});

const domainBlockSchema = z.object({
  domain: z.string().trim().min(1).max(500),
  reason: z.string().max(500).nullable().optional(),
});

/** /api/admin/moderation: reports and suspended servers (instance admins, web sessions). */
export const adminModerationRoutes = new Hono<AppEnv>()
  .use(requireWebSession())
  .use(requireSameOrigin())
  .get('/reports', async (c) => {
    const q = parseQuery(c, reportListQuery);
    return c.json(
      await c.var.services.moderation.listReports(principalOf(c), {
        ...(q.status && { status: q.status }),
        ...(q.limit !== undefined && { limit: q.limit }),
        ...(q.offset !== undefined && { offset: q.offset }),
      }),
    );
  })
  .post('/reports/:id/resolve', async (c) => {
    const input = await parseJson(c, resolveSchema);
    const report = await c.var.services.moderation.resolveReport(
      principalOf(c),
      c.req.param('id'),
      { action: input.action, note: input.note ?? null },
      { origin: publicOrigin(c.env ?? {}, c.req.url) },
    );
    return c.json({ report });
  })
  .get('/domain-blocks', async (c) =>
    c.json({ blocks: await c.var.services.moderation.listDomainBlocks(principalOf(c)) }),
  )
  .post('/domain-blocks', async (c) => {
    const input = await parseJson(c, domainBlockSchema);
    const result = await c.var.services.moderation.blockDomain(
      principalOf(c),
      { domain: input.domain, reason: input.reason ?? null },
      { origin: publicOrigin(c.env ?? {}, c.req.url) },
    );
    return c.json(result, 201);
  })
  .delete('/domain-blocks/:id', async (c) => {
    await c.var.services.moderation.unblockDomain(principalOf(c), c.req.param('id'));
    return c.body(null, 204);
  });
