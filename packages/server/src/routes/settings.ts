import { Hono } from 'hono';
import { parseJson } from '../http.ts';
import { principalOf, requirePrincipal } from '../middleware/principal.ts';
import {
  blogRevisionDisplaySchema,
  instanceGeneralSchema,
  instanceRevisionDisplaySchema,
  postRevisionDisplaySchema,
} from '../schemas.ts';
import type { AppEnv } from '../types.ts';

export const settingsRoutes = new Hono<AppEnv>()
  .get('/revision-display', async (c) =>
    c.json(await c.var.services.settings.getInstanceRevisionDisplay()),
  )
  .use(requirePrincipal())
  .put('/revision-display', async (c) => {
    const input = await parseJson(c, instanceRevisionDisplaySchema);
    return c.json(
      await c.var.services.settings.updateInstanceRevisionDisplay(principalOf(c), input),
    );
  })
  .get('/revision-display/blogs/:blogId', async (c) =>
    c.json(
      await c.var.services.settings.getBlogRevisionDisplay(principalOf(c), c.req.param('blogId')),
    ),
  )
  .put('/revision-display/blogs/:blogId', async (c) => {
    const input = await parseJson(c, blogRevisionDisplaySchema);
    return c.json(
      await c.var.services.settings.updateBlogRevisionDisplay(
        principalOf(c),
        c.req.param('blogId'),
        input,
      ),
    );
  })
  .get('/revision-display/posts/:postId', async (c) =>
    c.json(
      await c.var.services.settings.getPostRevisionDisplay(principalOf(c), c.req.param('postId')),
    ),
  )
  .put('/revision-display/posts/:postId', async (c) => {
    const { level } = await parseJson(c, postRevisionDisplaySchema);
    return c.json(
      await c.var.services.settings.updatePostRevisionDisplay(
        principalOf(c),
        c.req.param('postId'),
        level,
      ),
    );
  })
  .get('/instance', async (c) => c.json(await c.var.services.settings.getInstanceGeneral()))
  .put('/instance', async (c) => {
    const input = await parseJson(c, instanceGeneralSchema);
    return c.json(await c.var.services.settings.updateInstanceGeneral(principalOf(c), input));
  });
