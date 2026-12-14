import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { principalOf, requirePrincipal } from '../middleware/principal.ts';
import type { AppEnv } from '../types.ts';
import { readUpload } from './site.ts';

const THEME_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

const themeId = (c: Context<AppEnv>): string => {
  const id = c.req.param('id') ?? '';
  if (!THEME_ID.test(id)) {
    throw new HTTPException(404, { res: Response.json({ error: 'not_found' }, { status: 404 }) });
  }
  return id;
};

/** /api/themes: instance admins only (checked in the service). */
export const themeRoutes = new Hono<AppEnv>()
  .use(requirePrincipal())
  .get('/', async (c) => c.json({ themes: await c.var.services.themes.list(principalOf(c)) }))
  // Body: multipart (field "file") or raw application/zip. ?replace=1 overwrites an imported theme.
  .post('/import', async (c) => {
    const { body } = await readUpload(c);
    const replace = ['1', 'true'].includes(c.req.query('replace') ?? '');
    const result = await c.var.services.themes.importZip(principalOf(c), new Uint8Array(body), {
      replace,
    });
    return c.json(result, result.replaced ? 200 : 201);
  })
  .get('/:id/export', async (c) => {
    const { filename, bytes } = await c.var.services.themes.exportZip(principalOf(c), themeId(c));
    return new Response(bytes, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  })
  .get('/:id/preview', async (c) => {
    const theme = await c.var.services.themes.preview(principalOf(c), themeId(c));
    return c.json(theme);
  })
  .post('/:id/activate', async (c) =>
    c.json({ theme: await c.var.services.themes.activate(principalOf(c), themeId(c)) }),
  )
  .delete('/:id', async (c) => {
    await c.var.services.themes.remove(principalOf(c), themeId(c));
    return c.body(null, 204);
  });
