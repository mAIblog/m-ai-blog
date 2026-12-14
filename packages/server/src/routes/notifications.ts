import { Hono } from 'hono';
import { z } from 'zod';
import { parseJson, parseQuery } from '../http.ts';
import { principalOf, requirePrincipal } from '../middleware/principal.ts';
import type { AppEnv } from '../types.ts';

const listQuery = z.object({
  unread: z.enum(['1', 'true', '0', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  before: z.iso.datetime().optional(),
});

const markReadSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).max(200).optional(),
});

export const notificationRoutes = new Hono<AppEnv>()
  .use(requirePrincipal())
  .get('/', async (c) => {
    const q = parseQuery(c, listQuery);
    return c.json(
      await c.var.services.notifications.list(principalOf(c), {
        unreadOnly: q.unread === '1' || q.unread === 'true',
        ...(q.limit !== undefined && { limit: q.limit }),
        ...(q.before && { before: new Date(q.before) }),
      }),
    );
  })
  .get('/unread-count', async (c) =>
    c.json({ unreadCount: await c.var.services.notifications.unreadCount(principalOf(c)) }),
  )
  .post('/read', async (c) => {
    const { ids } = await parseJson(c, markReadSchema);
    return c.json(await c.var.services.notifications.markRead(principalOf(c), ids));
  });
