import { createMiddleware } from 'hono/factory';
import { publicOrigin } from '../oauth/provider.ts';
import type { AppEnv } from '../types.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defense in depth for cookie-authenticated writes (the session cookie is SameSite=Lax
 * already): a browser that says the request comes from another site, or an Origin that is not
 * this instance, is refused. Requests without either header (non-browser clients) pass.
 */
export const requireSameOrigin = () =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (SAFE_METHODS.has(c.req.method)) return next();
    if (c.req.header('sec-fetch-site') === 'cross-site') {
      return c.json({ error: 'forbidden', reason: 'cross_site' }, 403);
    }
    const origin = c.req.header('origin');
    if (origin) {
      // An opaque origin ("null": sandboxed frames, some redirects) is never this instance.
      const allowed = new Set([new URL(c.req.url).origin, publicOrigin(c.env ?? {}, c.req.url)]);
      if (!allowed.has(origin)) return c.json({ error: 'forbidden', reason: 'cross_site' }, 403);
    }
    await next();
  });
