// OGP image Worker: renders the per-post / per-blog cards (design B) and keeps them in R2.
// Reached only through the main Worker's service binding (OGP); it has no public route.
//
//   POST   /render        RenderRequest (protocol.ts) -> image/png; {"warm": true} -> 202/204
//   DELETE /posts/:id     drops every stored image of a post
import { MissingAssetError } from './assets.ts';
import { imageKey, isId, parseRenderRequest, postPrefix, type RenderRequest } from './protocol.ts';
import { renderPng } from './render.ts';

export interface Env {
  /** fonts/, emoji/ (uploaded by scripts/upload-assets.mjs) and the generated ogp/ images. */
  OGP_ASSETS: R2Bucket;
}

const png = (body: BodyInit, cache: 'hit' | 'miss', key: string): Response =>
  new Response(body, {
    headers: { 'Content-Type': 'image/png', 'X-Ogp-Cache': cache, 'X-Ogp-Key': key },
  });

async function generate(env: Env, request: RenderRequest, key: string): Promise<Uint8Array> {
  const started = Date.now();
  const image = await renderPng(env.OGP_ASSETS, request);
  console.log(`ogp rendered ${key} in ${Date.now() - started} ms (${image.byteLength} bytes)`);
  return image;
}

const store = (env: Env, key: string, image: Uint8Array): Promise<unknown> =>
  env.OGP_ASSETS.put(key, image, {
    httpMetadata: { contentType: 'image/png', cacheControl: 'public, max-age=31536000, immutable' },
  });

async function handleRender(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const request = parseRenderRequest(await req.json().catch(() => null));
  if (!request) return Response.json({ error: 'invalid_request' }, { status: 400 });
  const key = imageKey(request);

  if (request.warm) {
    if (await env.OGP_ASSETS.head(key)) return new Response(null, { status: 204 });
    ctx.waitUntil(
      generate(env, request, key)
        .then((image) => store(env, key, image))
        .catch((error: unknown) => console.error(`ogp warm ${key} failed`, error)),
    );
    return new Response(null, { status: 202 });
  }

  const stored = await env.OGP_ASSETS.get(key);
  if (stored) return png(stored.body, 'hit', key);
  try {
    const image = await generate(env, request, key);
    ctx.waitUntil(store(env, key, image).catch((error: unknown) => console.error(error)));
    return png(image, 'miss', key);
  } catch (error) {
    console.error(`ogp render ${key} failed`, error);
    const missing = error instanceof MissingAssetError;
    return Response.json(
      { error: missing ? 'assets_missing' : 'render_failed' },
      { status: missing ? 503 : 500 },
    );
  }
}

async function purgePost(env: Env, postId: string): Promise<Response> {
  let cursor: string | undefined;
  do {
    const list = await env.OGP_ASSETS.list({ prefix: postPrefix(postId), cursor });
    if (list.objects.length > 0) await env.OGP_ASSETS.delete(list.objects.map((o) => o.key));
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor);
  return new Response(null, { status: 204 });
}

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (req.method === 'POST' && pathname === '/render') return handleRender(req, env, ctx);
    const post = /^\/posts\/([^/]+)$/.exec(pathname);
    if (req.method === 'DELETE' && post?.[1] && isId(post[1])) return purgePost(env, post[1]);
    if (req.method === 'GET' && pathname === '/health') return Response.json({ status: 'ok' });
    return Response.json({ error: 'not_found' }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
