import { INVITE_COOKIE } from '@m-ai-blog/core';
import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import type { AppEnv } from '../types.ts';

const INVITE_COOKIE_MAX_AGE = 60 * 60;

/** Public sign-up helpers: registration mode and invite inspection / hand-off to Better Auth. */
export const registrationRoutes = new Hono<AppEnv>()
  .get('/registration', async (c) => c.json({ mode: await c.var.services.registration.getMode() }))
  .get('/invites/:token', async (c) =>
    c.json(await c.var.services.registration.inspectInvite(c.req.param('token'))),
  )
  // Stores the token in an HttpOnly cookie scoped to the auth endpoints, so email and OAuth
  // sign-ups (which leave the site and come back) both carry it into the user.create hook.
  .post('/invites/:token/claim', async (c) => {
    const token = c.req.param('token');
    const inspection = await c.var.services.registration.inspectInvite(token);
    if (!inspection.valid) return c.json({ error: 'invite_invalid', ...inspection }, 410);
    setCookie(c, INVITE_COOKIE, token, {
      path: '/api/auth',
      httpOnly: true,
      sameSite: 'Lax',
      secure: new URL(c.req.url).protocol === 'https:',
      maxAge: INVITE_COOKIE_MAX_AGE,
    });
    return c.json(inspection);
  })
  .delete('/invites/claim', (c) => {
    deleteCookie(c, INVITE_COOKIE, { path: '/api/auth' });
    return c.body(null, 204);
  });
