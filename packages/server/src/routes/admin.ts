import { EmailRateLimitError, inviteEmail } from '@m-ai-blog/core';
import { Hono } from 'hono';
import { z } from 'zod';
import { parseJson, parseQuery } from '../http.ts';
import { principalOf, requireWebSession } from '../middleware/principal.ts';
import type { AppEnv } from '../types.ts';

const userListQuery = z.object({
  status: z.enum(['active', 'pending', 'suspended']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const userPatchSchema = z
  .object({
    role: z.enum(['admin', 'member']).optional(),
    status: z.enum(['active', 'suspended']).optional(),
  })
  .refine((v) => v.role !== undefined || v.status !== undefined, 'role or status is required');

export const createInviteSchema = z.object({
  email: z.email().max(320).nullable().optional(),
  role: z.enum(['admin', 'member']).optional(),
  maxUses: z.number().int().min(1).max(10_000).nullable().optional(),
  expiresInHours: z
    .number()
    .int()
    .min(1)
    .max(90 * 24)
    .optional(),
  note: z.string().max(500).nullable().optional(),
  /** Also email the sign-up link to `email` (required then). */
  sendEmail: z.boolean().optional(),
});

/** What happened to the invite email: sent, only logged (no sender configured) or refused. */
export type InviteEmailDelivery = 'sent' | 'logged' | 'rate_limited' | 'failed';

const registrationSchema = z.object({ mode: z.enum(['invite', 'approval', 'open']) });

/** /api/admin: instance administration (admins with a web session only). */
export const adminRoutes = new Hono<AppEnv>()
  .use(requireWebSession())
  .get('/users', async (c) => {
    const q = parseQuery(c, userListQuery);
    return c.json(
      await c.var.services.admin.listUsers(principalOf(c), {
        ...(q.status && { status: q.status }),
        ...(q.limit !== undefined && { limit: q.limit }),
        ...(q.offset !== undefined && { offset: q.offset }),
      }),
    );
  })
  /** Site search: published revisions still waiting for their search text (design §4.3). */
  .get('/search/reindex', async (c) =>
    c.json({ remaining: await c.var.services.search.pendingReindex(principalOf(c)) }),
  )
  /** Fills in the search text of up to 100 more of them; call again while remaining > 0. */
  .post('/search/reindex', async (c) =>
    c.json(await c.var.services.search.reindex(principalOf(c), { limit: 100 })),
  )
  .patch('/users/:id', async (c) => {
    const input = await parseJson(c, userPatchSchema);
    return c.json(
      await c.var.services.admin.updateUser(principalOf(c), c.req.param('id'), {
        ...(input.role && { role: input.role }),
        ...(input.status && { status: input.status }),
      }),
    );
  })
  .post('/users/:id/approve', async (c) =>
    c.json(await c.var.services.admin.approveUser(principalOf(c), c.req.param('id'))),
  )
  .post('/users/:id/reject', async (c) =>
    c.json(await c.var.services.admin.rejectUser(principalOf(c), c.req.param('id'))),
  )
  .get('/invites', async (c) =>
    c.json({ invites: await c.var.services.admin.listInvites(principalOf(c)) }),
  )
  .post('/invites', async (c) => {
    const input = await parseJson(c, createInviteSchema);
    if (input.sendEmail && !input.email) {
      return c.json(
        { error: 'validation', message: 'email is required to send the invite by email' },
        400,
      );
    }
    const principal = principalOf(c);
    const { admin, site, context } = c.var.services;
    const created = await admin.createInvite(principal, {
      ...(input.email !== undefined && { email: input.email }),
      ...(input.role && { role: input.role }),
      ...(input.maxUses !== undefined && { maxUses: input.maxUses }),
      ...(input.expiresInHours !== undefined && { expiresInHours: input.expiresInHours }),
      ...(input.note !== undefined && { note: input.note }),
    });
    if (!input.sendEmail || !created.invite.email) return c.json(created, 201);

    const origin = new URL(c.env?.BETTER_AUTH_URL ?? c.req.url).origin;
    const [siteInfo, inviter] = await Promise.all([
      site.getSite(),
      context.repo.getUser(principal.userId),
    ]);
    let emailDelivery: InviteEmailDelivery;
    try {
      await c.var.mailer.send({
        to: created.invite.email,
        ...inviteEmail({
          siteName: siteInfo.name,
          inviterName: inviter?.name ?? siteInfo.name,
          url: new URL(created.path, origin).toString(),
          origin,
          role: created.invite.role,
          expiresAt: created.invite.expiresAt,
        }),
      });
      emailDelivery = c.var.mailer.delivers ? 'sent' : 'logged';
    } catch (error) {
      if (!(error instanceof EmailRateLimitError)) console.error('invite email failed', error);
      emailDelivery = error instanceof EmailRateLimitError ? 'rate_limited' : 'failed';
    }
    // The invite exists either way: the link is still shown so it can be shared by hand.
    return c.json({ ...created, emailDelivery }, 201);
  })
  .delete('/invites/:id', async (c) =>
    c.json(await c.var.services.admin.revokeInvite(principalOf(c), c.req.param('id'))),
  )
  .get('/registration', async (c) =>
    c.json(await c.var.services.admin.getRegistrationMode(principalOf(c))),
  )
  .put('/registration', async (c) => {
    const { mode } = await parseJson(c, registrationSchema);
    return c.json(await c.var.services.admin.setRegistrationMode(principalOf(c), mode));
  });
