import { BOOTSTRAP_COOKIE, INVITE_COOKIE } from '@m-ai-blog/core';
import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import type { AppEnv } from '../types.ts';

const INVITE_COOKIE_MAX_AGE = 60 * 60;
const BOOTSTRAP_COOKIE_MAX_AGE = 60 * 60;
const MAX_BOOTSTRAP_TOKEN_LENGTH = 512;

/** Public sign-up helpers: registration mode and invite inspection / hand-off to Better Auth. */
export const registrationRoutes = new Hono<AppEnv>()
  .get('/registration', async (c) => {
    const { registration } = c.var.services;
    const [mode, bootstrap] = await Promise.all([
      registration.getMode(),
      registration.getBootstrapState(),
    ]);
    return c.json({ mode, bootstrap });
  })
  // The first admin's sign-up: checks BOOTSTRAP_TOKEN and hands it to the auth endpoints the same
  // way as an invite (HttpOnly cookie), so email and OAuth sign-ups both carry it.
  .post('/bootstrap/claim', async (c) => {
    const { registration } = c.var.services;
    const state = await registration.getBootstrapState();
    if (state === 'done') return c.json({ error: 'already_bootstrapped' }, 410);
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null;
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    if (
      state !== 'token' ||
      token.length > MAX_BOOTSTRAP_TOKEN_LENGTH ||
      !(await registration.checkBootstrapToken(token))
    ) {
      return c.json({ error: 'bootstrap_token_invalid' }, 403);
    }
    setCookie(c, BOOTSTRAP_COOKIE, token, {
      path: '/api/auth',
      httpOnly: true,
      sameSite: 'Lax',
      secure: new URL(c.req.url).protocol === 'https:',
      maxAge: BOOTSTRAP_COOKIE_MAX_AGE,
    });
    return c.json({ ok: true });
  })
  .delete('/bootstrap/claim', (c) => {
    deleteCookie(c, BOOTSTRAP_COOKIE, { path: '/api/auth' });
    return c.body(null, 204);
  })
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
