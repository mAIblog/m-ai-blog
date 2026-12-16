import { MAX_LEGAL_LENGTH, SITE_IMAGE_KINDS, type SiteImageKind } from '@m-ai-blog/core';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { parseJson } from '../http.ts';
import { principalOf, requirePrincipal } from '../middleware/principal.ts';
import type { AppEnv } from '../types.ts';

const badRequest = (message: string) =>
  new HTTPException(400, { res: Response.json({ error: 'validation', message }, { status: 400 }) });

export const siteUpdateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  tagline: z.string().trim().max(200).nullable().optional(),
  allowBlogAppearanceOverride: z.boolean().optional(),
});

const legalText = z
  .string()
  .max(MAX_LEGAL_LENGTH + 1000)
  .nullable()
  .optional();

export const legalUpdateSchema = z.object({ terms: legalText, privacy: legalText });

export const blogAppearanceSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  accentColor: z.string().trim().max(64).nullable().optional(),
  headerImageAssetId: z.string().min(1).max(64).nullable().optional(),
  iconAssetId: z.string().min(1).max(64).nullable().optional(),
  iconDarkAssetId: z.string().min(1).max(64).nullable().optional(),
});

const imageKind = (c: Context<AppEnv>): SiteImageKind => {
  const kind = c.req.param('kind');
  if (!SITE_IMAGE_KINDS.includes(kind as SiteImageKind)) throw badRequest('unknown image kind');
  return kind as SiteImageKind;
};

/** Reads an uploaded file from multipart (field "file") or a raw request body. */
export async function readUpload(c: Context<AppEnv>): Promise<{ mime: string; body: ArrayBuffer }> {
  const type = c.req.header('Content-Type') ?? '';
  if (type.startsWith('multipart/form-data')) {
    const form = await c.req.formData().catch(() => {
      throw badRequest('invalid multipart body');
    });
    const file = form.get('file');
    if (!(file instanceof File)) throw badRequest('file is required');
    return { mime: file.type, body: await file.arrayBuffer() };
  }
  return { mime: type.split(';')[0]!.trim(), body: await c.req.arrayBuffer() };
}

/** /api/site: GET is public; changes need an instance admin. */
export const siteRoutes = new Hono<AppEnv>()
  .get('/', async (c) => c.json(await c.var.services.site.getSite()))
  .use(requirePrincipal())
  .put('/', async (c) => {
    const input = await parseJson(c, siteUpdateSchema);
    return c.json(await c.var.services.site.updateSite(principalOf(c), input));
  })
  .get('/legal', async (c) => c.json(await c.var.services.site.getLegalSettings(principalOf(c))))
  .put('/legal', async (c) => {
    const input = await parseJson(c, legalUpdateSchema);
    return c.json(await c.var.services.site.updateLegal(principalOf(c), input));
  })
  .put('/images/:kind', async (c) => {
    const kind = imageKind(c);
    const upload = await readUpload(c);
    return c.json(await c.var.services.site.uploadImage(principalOf(c), kind, upload));
  })
  .delete('/images/:kind', async (c) =>
    c.json(await c.var.services.site.clearImage(principalOf(c), imageKind(c))),
  );

/** Mounted on /api/blogs next to the blog routes. */
export const appearanceRoutes = new Hono<AppEnv>()
  .use(requirePrincipal())
  .get('/:id/appearance', async (c) =>
    c.json(await c.var.services.site.getBlogAppearanceSettings(principalOf(c), c.req.param('id'))),
  )
  .put('/:id/appearance', async (c) => {
    const input = await parseJson(c, blogAppearanceSchema);
    return c.json(
      await c.var.services.site.updateBlogAppearance(principalOf(c), c.req.param('id'), input),
    );
  });

/** GET /media/site/<key>: logo, favicon, OGP image and theme assets. */
export const siteMediaRoutes = new Hono<AppEnv>().get('/*', async (c) => {
  const key = decodeURIComponent(new URL(c.req.url).pathname.replace(/^\/media\//, ''));
  const media = await c.var.services.site.getMedia(key);
  if (!media) return c.json({ error: 'not_found' }, 404);
  const etag = `"${media.asset.id}"`;
  const headers = {
    'Cache-Control': 'public, max-age=31536000, immutable',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
  };
  if (c.req.header('If-None-Match') === etag) {
    await media.object.body.cancel();
    return new Response(null, { status: 304, headers });
  }
  return new Response(media.object.body, {
    headers: {
      ...headers,
      'Content-Type': media.asset.mime,
      'Content-Length': String(media.object.size),
    },
  });
});
