import { mediaPath, type AssetRecord } from '@m-ai-blog/core';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { parseJson, parseQuery } from '../http.ts';
import { principalOf, requirePrincipal } from '../middleware/principal.ts';
import { listAssetsQuery, requestUploadSchema } from '../schemas.ts';
import type { AppEnv } from '../types.ts';

const toJson = (asset: AssetRecord) => ({ ...asset, url: mediaPath(asset) });

const badRequest = (message: string) =>
  new HTTPException(400, {
    res: Response.json({ error: 'validation', message }, { status: 400 }),
  });

export const assetRoutes = new Hono<AppEnv>()
  .use(requirePrincipal())
  .get('/', async (c) => {
    const { blogId } = parseQuery(c, listAssetsQuery);
    const assets = await c.var.services.assets.listAssets(principalOf(c), blogId);
    return c.json({ assets: assets.map(toJson) });
  })
  // Browser upload: multipart/form-data with fields blogId and file.
  .post('/', async (c) => {
    const form = await c.req.formData().catch(() => {
      throw badRequest('multipart/form-data body required');
    });
    const blogId = form.get('blogId');
    const file = form.get('file');
    if (typeof blogId !== 'string' || !blogId) throw badRequest('blogId is required');
    if (!(file instanceof File)) throw badRequest('file is required');
    const asset = await c.var.services.assets.uploadDirect(principalOf(c), {
      blogId,
      filename: file.name || null,
      mime: file.type,
      body: await file.arrayBuffer(),
    });
    return c.json({ asset: toJson(asset) }, 201);
  })
  // Two-step flow for MCP clients: request a one-time URL, PUT the bytes, then finalize.
  .post('/upload-url', async (c) => {
    const input = await parseJson(c, requestUploadSchema);
    const ticket = await c.var.services.assets.requestUpload(principalOf(c), {
      ...input,
      filename: input.filename ?? null,
    });
    const uploadUrl = new URL(ticket.uploadPath, c.req.url).toString();
    return c.json(
      {
        assetId: ticket.assetId,
        uploadUrl,
        method: 'PUT',
        headers: { 'Content-Type': input.mime },
        expiresAt: ticket.expiresAt,
        maxBytes: ticket.maxBytes,
      },
      201,
    );
  })
  .post('/:id/finalize', async (c) => {
    const asset = await c.var.services.assets.finalize(principalOf(c), c.req.param('id'));
    return c.json({ asset: toJson(asset) });
  })
  .delete('/:id', async (c) => {
    await c.var.services.assets.deleteAsset(principalOf(c), c.req.param('id'));
    return c.body(null, 204);
  });

/** PUT /api/uploads/:token — the token is the credential (no session). */
export const uploadRoutes = new Hono<AppEnv>().put('/:token', async (c) => {
  const length = c.req.header('Content-Length');
  const result = await c.var.services.assets.receiveUpload(c.req.param('token'), {
    contentType: c.req.header('Content-Type') ?? null,
    contentLength: length === undefined ? null : Number(length),
    body: () => c.req.arrayBuffer(),
  });
  return c.json(result);
});

/** GET /media/<key>: finalized assets only; keys are immutable so cache aggressively. */
export const mediaRoutes = new Hono<AppEnv>().get('/*', async (c) => {
  const key = decodeURIComponent(new URL(c.req.url).pathname.replace(/^\/media\//, ''));
  const media = key ? await c.var.services.assets.getMedia(key) : null;
  if (!media) return c.json({ error: 'not_found' }, 404);
  const etag = `"${media.asset.id}"`;
  const headers = {
    'Cache-Control': 'public, max-age=31536000, immutable',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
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
