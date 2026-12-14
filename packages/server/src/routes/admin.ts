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
});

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
    return c.json(
      await c.var.services.admin.createInvite(principalOf(c), {
        ...(input.email !== undefined && { email: input.email }),
        ...(input.role && { role: input.role }),
        ...(input.maxUses !== undefined && { maxUses: input.maxUses }),
        ...(input.expiresInHours !== undefined && { expiresInHours: input.expiresInHours }),
        ...(input.note !== undefined && { note: input.note }),
      }),
      201,
    );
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
