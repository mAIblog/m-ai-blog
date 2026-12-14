import type { Services } from '@m-ai-blog/core';
import { Hono } from 'hono';
import { getAuth, isGithubEnabled } from './auth.ts';
import type { ServerEnv } from './env.ts';
import { errorResponse } from './http.ts';
import {
  principalMiddleware,
  sessionPrincipalResolver,
  type PrincipalResolver,
} from './middleware/principal.ts';
import { requireSession } from './middleware/session.ts';
import { assetRoutes, mediaRoutes, uploadRoutes } from './routes/assets.ts';
import { blogRoutes } from './routes/blogs.ts';
import { adminRoutes } from './routes/admin.ts';
import { registrationRoutes } from './routes/invites.ts';
import { notificationRoutes } from './routes/notifications.ts';
import { orgBlogRoutes, orgInvitationRoutes } from './routes/orgs.ts';
import { postRoutes } from './routes/posts.ts';
import { feedRoutes, publicApiRoutes } from './routes/public.ts';
import { settingsRoutes } from './routes/settings.ts';
import { appearanceRoutes, siteMediaRoutes, siteRoutes } from './routes/site.ts';
import { themeRoutes } from './routes/themes.ts';
import { agentPolicyRoutes, postAgentRoutes, suggestionRoutes } from './routes/agent.ts';
import { agentRoutes, oauthRoutes } from './oauth/routes.ts';
import { createServerWorker } from './oauth/provider.ts';
import { buildServices, type ServiceOptions } from './services.ts';
import type { AppEnv } from './types.ts';

/** Path prefixes owned by this app; everything else is rendered by the web frontend. */
export const SERVER_PATH_PREFIXES = [
  '/api',
  '/mcp',
  '/oauth',
  '/.well-known',
  '/inbox',
  '/users',
  '/media',
  '/feed.xml',
];

const BLOG_FEED_PATH = /^\/@[^/]+\/feed\.xml$/;

export const isServerPath = (pathname: string): boolean =>
  BLOG_FEED_PATH.test(pathname) ||
  SERVER_PATH_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

export interface AppOptions extends ServiceOptions {
  /** Overrides service construction (tests). */
  services?: (env: ServerEnv) => Services;
  /** Overrides how the acting principal is resolved (tests, future agent tokens). */
  resolvePrincipal?: PrincipalResolver;
}

export const createApp = (options: AppOptions = {}) => {
  const app = new Hono<AppEnv>();
  const cache = new WeakMap<object, Services>();
  const servicesFor = (env: ServerEnv): Services => {
    let services = cache.get(env);
    if (!services) {
      services = options.services ? options.services(env) : buildServices(env, options);
      cache.set(env, services);
    }
    return services;
  };

  app.get('/api/health', (c) => c.json({ status: 'ok' }));

  app.on(['GET', 'POST'], '/api/auth/*', (c) => getAuth(c.env).handler(c.req.raw));

  app.get('/api/auth-config', (c) =>
    c.json({ emailPassword: true, github: isGithubEnabled(c.env) }),
  );

  app.use('*', async (c, next) => {
    c.set('services', servicesFor(c.env));
    await next();
  });

  const resolvePrincipal = principalMiddleware(
    options.resolvePrincipal ?? sessionPrincipalResolver,
  );
  app.use('/api/*', resolvePrincipal);
  app.use('/oauth/*', resolvePrincipal);

  app.get('/api/me', requireSession(), (c) => c.json({ user: c.get('user') }));

  app.route('/api/blogs', appearanceRoutes);
  app.route('/api/blogs', blogRoutes);
  app.route('/api/blogs', orgBlogRoutes);
  app.route('/api/org-invitations', orgInvitationRoutes);
  app.route('/api/posts', postRoutes);
  app.route('/api/assets', assetRoutes);
  app.route('/api/uploads', uploadRoutes);
  app.route('/api/settings', settingsRoutes);
  app.route('/api/notifications', notificationRoutes);
  app.route('/api/admin', adminRoutes);
  app.route('/api', registrationRoutes);
  app.route('/api/public', publicApiRoutes);
  app.route('/api/site', siteRoutes);
  app.route('/api/themes', themeRoutes);
  app.route('/media/site', siteMediaRoutes);
  app.route('/media', mediaRoutes);
  app.route('/', feedRoutes);
  // Registered after the routers above so their public routes keep precedence.
  app.route('/api/posts', postAgentRoutes);
  app.route('/api/blogs', agentPolicyRoutes);
  app.route('/api/suggestions', suggestionRoutes);
  app.route('/api/agents', agentRoutes);
  app.route('/oauth', oauthRoutes);

  // Placeholders for later phases (ActivityPub).
  for (const prefix of ['/inbox', '/users']) {
    app.all(prefix, (c) => c.json({ error: 'not_implemented' }, 501));
    app.all(`${prefix}/*`, (c) => c.json({ error: 'not_implemented' }, 501));
  }

  app.notFound((c) => c.json({ error: 'not_found' }, 404));

  app.onError((err, c) => errorResponse(c, err));

  return Object.assign(app, { servicesFor });
};

export type ServerApp = ReturnType<typeof createApp>;

/**
 * The Worker-facing entry for server paths: workers-oauth-provider in front of the Hono app
 * (OAuth discovery/token/registration and the bearer-protected /mcp).
 */
export const createServer = (options: AppOptions = {}) => {
  const app = createApp(options);
  return createServerWorker({ app, services: app.servicesFor });
};