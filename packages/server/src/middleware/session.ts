import { createMiddleware } from 'hono/factory';
import { getAuth } from '../auth.ts';
import type { AppEnv } from '../types.ts';

// Session cookies are issued and verified on the Hono side only.
export const sessionMiddleware = () =>
  createMiddleware<AppEnv>(async (c, next) => {
    const result = await getAuth(c.env).api.getSession({ headers: c.req.raw.headers });
    c.set('user', result?.user ?? null);
    c.set('session', result?.session ?? null);
    await next();
  });

export const requireSession = () =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (!c.get('user')) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    await next();
  });
