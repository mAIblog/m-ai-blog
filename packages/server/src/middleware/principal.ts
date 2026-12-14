import { sessionPrincipal, type Principal } from '@m-ai-blog/core';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { getAuth } from '../auth.ts';
import type { AppEnv } from '../types.ts';

export type PrincipalResolver = (c: Context<AppEnv>) => Promise<Principal | null>;

/** Default: Better Auth web session. MCP/agent bearer tokens will plug in here (Phase 2). */
export const sessionPrincipalResolver: PrincipalResolver = async (c) => {
  const result = await getAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  c.set('user', result?.user ?? null);
  c.set('session', result?.session ?? null);
  // Pending (awaiting approval) and suspended accounts keep a session but act as nobody.
  if (!result || (result.user.status ?? 'active') !== 'active') return null;
  return sessionPrincipal(result.user.id);
};

export const principalMiddleware = (resolve: PrincipalResolver) =>
  createMiddleware<AppEnv>(async (c, next) => {
    c.set('principal', await resolve(c));
    await next();
  });

export const requirePrincipal = () =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (!c.get('principal')) return c.json({ error: 'unauthorized' }, 401);
    await next();
  });

/** Human-only endpoints (approve): agent tokens are rejected even if otherwise authorized. */
export const requireWebSession = () =>
  createMiddleware<AppEnv>(async (c, next) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'unauthorized' }, 401);
    if (principal.via !== 'session') {
      return c.json({ error: 'forbidden', reason: 'session_required' }, 403);
    }
    await next();
  });

export const principalOf = (c: Context<AppEnv>): Principal => {
  const principal = c.get('principal');
  if (!principal) throw new Error('principal missing; route must use requirePrincipal()');
  return principal;
};
