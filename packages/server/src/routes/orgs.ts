import { Hono } from 'hono';
import { z } from 'zod';
import { parseJson } from '../http.ts';
import { principalOf, requirePrincipal } from '../middleware/principal.ts';
import type { AppEnv } from '../types.ts';

const orgRole = z.enum(['owner', 'admin', 'editor', 'author']);

const orgUpdateSchema = z.object({
  handle: z.string().trim().min(1).max(30).optional(),
  displayName: z.string().trim().min(1).max(100).optional(),
  summary: z.string().max(2000).nullable().optional(),
  avatarAssetId: z.string().min(1).max(64).nullable().optional(),
  showPostAuthor: z.boolean().optional(),
});

export const orgInviteSchema = z
  .object({
    userId: z.string().min(1).max(64).optional(),
    email: z.email().max(254).optional(),
    role: orgRole,
  })
  .refine((v) => v.userId !== undefined || v.email !== undefined, {
    message: 'userId or email is required',
  });

const roleSchema = z.object({ role: orgRole });

/** Mounted on /api/blogs: org settings, members and invitations of an org blog. */
export const orgBlogRoutes = new Hono<AppEnv>()
  .use(requirePrincipal())
  .get('/:id/org', async (c) =>
    c.json(await c.var.services.orgs.get(principalOf(c), c.req.param('id'))),
  )
  .patch('/:id/org', async (c) => {
    const input = await parseJson(c, orgUpdateSchema);
    return c.json(await c.var.services.orgs.update(principalOf(c), c.req.param('id'), input));
  })
  .get('/:id/members', async (c) => {
    const view = await c.var.services.orgs.get(principalOf(c), c.req.param('id'));
    return c.json({ members: view.members, myRole: view.myRole });
  })
  // Consent based: existing users get an invitation to accept, unknown emails a sign-up link.
  .post('/:id/members', async (c) => {
    const input = await parseJson(c, orgInviteSchema);
    return c.json(
      await c.var.services.orgs.invite(principalOf(c), c.req.param('id'), {
        role: input.role,
        ...(input.userId !== undefined && { userId: input.userId }),
        ...(input.email !== undefined && { email: input.email }),
      }),
      201,
    );
  })
  .patch('/:id/members/:userId', async (c) => {
    const { role } = await parseJson(c, roleSchema);
    await c.var.services.orgs.changeRole(
      principalOf(c),
      c.req.param('id'),
      c.req.param('userId'),
      role,
    );
    return c.body(null, 204);
  })
  .delete('/:id/members/:userId', async (c) => {
    await c.var.services.orgs.removeMember(
      principalOf(c),
      c.req.param('id'),
      c.req.param('userId'),
    );
    return c.body(null, 204);
  })
  .post('/:id/leave', async (c) => {
    await c.var.services.orgs.leave(principalOf(c), c.req.param('id'));
    return c.body(null, 204);
  })
  .delete('/:id/invitations/:invitationId', async (c) => {
    await c.var.services.orgs.revokeInvitation(
      principalOf(c),
      c.req.param('id'),
      c.req.param('invitationId'),
    );
    return c.body(null, 204);
  });

/** /api/org-invitations: invitations addressed to the signed-in user. */
export const orgInvitationRoutes = new Hono<AppEnv>()
  .use(requirePrincipal())
  .get('/', async (c) =>
    c.json({ invitations: await c.var.services.orgs.listMyInvitations(principalOf(c)) }),
  )
  .post('/:id/accept', async (c) =>
    c.json(await c.var.services.orgs.respond(principalOf(c), c.req.param('id'), true)),
  )
  .post('/:id/decline', async (c) =>
    c.json(await c.var.services.orgs.respond(principalOf(c), c.req.param('id'), false)),
  );
