import { requireInstanceAdmin, requireSessionPrincipal } from '@m-ai-blog/core';
import { Hono } from 'hono';
import { z } from 'zod';
import { parseJson } from '../http.ts';
import { principalOf, requirePrincipal } from '../middleware/principal.ts';
import { pluginRuntimeOf } from '../services.ts';
import type { AppEnv } from '../types.ts';

const updateSchema = z.object({
  enabled: z.boolean().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

/** /api/instance/plugins: enable / disable plugins and edit their settings (instance admins). */
export const pluginAdminRoutes = new Hono<AppEnv>()
  .use(requirePrincipal())
  .use(async (c, next) => {
    const principal = principalOf(c);
    requireSessionPrincipal(principal, 'plugin administration');
    await requireInstanceAdmin(c.var.services.context.repo, principal);
    await next();
  })
  .get('/', async (c) => {
    const runtime = pluginRuntimeOf(c.var.services);
    return c.json({ plugins: runtime ? await runtime.describe() : [] });
  })
  .put('/:name', async (c) => {
    const runtime = pluginRuntimeOf(c.var.services);
    if (!runtime) return c.json({ error: 'not_found' }, 404);
    const input = await parseJson(c, updateSchema);
    const principal = principalOf(c);
    const plugin = await runtime.update(c.req.param('name'), {
      ...(input.enabled !== undefined && { enabled: input.enabled }),
      ...(input.settings !== undefined && { settings: input.settings }),
    });
    await c.var.services.context.repo.insertAudit({
      blogId: null,
      actorUserId: principal.userId,
      action: 'plugin.update',
      targetType: 'plugin',
      targetId: plugin.name,
      metadata: { enabled: plugin.enabled, settingsChanged: input.settings !== undefined },
    });
    return c.json({ plugin });
  });
