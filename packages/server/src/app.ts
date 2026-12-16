import type { EmailPort, Services } from '@m-ai-blog/core';
import { Hono } from 'hono';
import { getAuth, isGithubEnabled } from './auth.ts';
import { contactMailerFor, mailerFor } from './email.ts';
import type { ServerEnv } from './env.ts';
import { errorResponse } from './http.ts';
import {
  principalMiddleware,
  sessionPrincipalResolver,
  type PrincipalResolver,
} from './middleware/principal.ts';
import { requireSession } from './middleware/session.ts';
import type { AccountAuth } from './account-auth.ts';
import { accountRoutes, blogExportRoutes } from './routes/account.ts';
import { assetRoutes, mediaRoutes, uploadRoutes } from './routes/assets.ts';
import { blogRoutes } from './routes/blogs.ts';
import { followRoutes, myPageRoutes } from './routes/follows.ts';
import { pluginAdminRoutes } from './routes/plugins.ts';
import { adminRoutes } from './routes/admin.ts';
import { adminModerationRoutes, moderationRoutes } from './routes/moderation.ts';
import { registrationRoutes } from './routes/invites.ts';
import { notificationRoutes } from './routes/notifications.ts';
import { orgBlogRoutes, orgInvitationRoutes } from './routes/orgs.ts';
import { postRoutes } from './routes/posts.ts';
import { ogpRoutes } from './ogp.ts';
import { feedRoutes, publicApiRoutes } from './routes/public.ts';
import { settingsRoutes } from './routes/settings.ts';
import { appearanceRoutes, siteMediaRoutes, siteRoutes } from './routes/site.ts';
import { blogContactRoutes, contactRoutes, siteContactRoutes } from './routes/contact.ts';
import { themeRoutes } from './routes/themes.ts';
import { blogReactionRoutes, reactionRoutes } from './routes/reactions.ts';
import { agentPolicyRoutes, postAgentRoutes, suggestionRoutes } from './routes/agent.ts';
import { agentRoutes, oauthRoutes } from './oauth/routes.ts';
import { createServerWorker } from './oauth/provider.ts';
import { buildServices, pluginHostFor, pluginRuntimeOf, type ServiceOptions } from './services.ts';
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
  '/sitemap.xml',
  '/robots.txt',
  '/og',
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
  /** Overrides the mailer (tests). */
  mailer?: (env: ServerEnv) => EmailPort;
  /** Overrides the mailer of contact form messages (tests). */
  contactMailer?: (env: ServerEnv) => EmailPort;
  /** Overrides Better Auth for re-authentication before account deletion (tests). */
  accountAuth?: AccountAuth;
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

  const mailer = (env: ServerEnv): EmailPort => (options.mailer ?? mailerFor)(env);

  // What the login / sign-up screens offer. emailDelivery: whether emails really leave the
  // instance (false: they are only logged, e.g. local development).
  app.get('/api/auth-config', (c) =>
    c.json({
      emailPassword: true,
      github: isGithubEnabled(c.env),
      passkey: true,
      emailDelivery: mailer(c.env).delivers,
    }),
  );

  app.use('*', async (c, next) => {
    c.set('services', servicesFor(c.env));
    c.set('mailer', mailer(c.env));
    c.set('contactMailer', (options.contactMailer ?? contactMailerFor)(c.env ?? {}));
    c.set('accountAuth', options.accountAuth);
    await next();
  });

  const resolvePrincipal = principalMiddleware(
    options.resolvePrincipal ?? sessionPrincipalResolver,
  );
  app.use('/api/*', resolvePrincipal);
  app.use('/oauth/*', resolvePrincipal);

  // Plugin routes (design §6) come first so plugins can own paths such as /users/* and take
  // part in content negotiation; a 404 from a plugin falls through to the routes below.
  const principalResolver = options.resolvePrincipal ?? sessionPrincipalResolver;
  app.use('*', async (c, next) => {
    const runtime = pluginRuntimeOf(c.var.services);
    if (runtime?.host.match(c.req.raw)) {
      const response = await runtime.handleRequest(c.req.raw, {
        principal: () => principalResolver(c),
        waitUntil: (promise) => {
          try {
            c.executionCtx.waitUntil(promise);
          } catch {
            // no execution context (tests): let it run detached
            void promise.catch(() => undefined);
          }
        },
      });
      if (response) return response;
    }
    await next();
  });

  app.get('/api/me', requireSession(), (c) => c.json({ user: c.get('user') }));
  app.route('/api/me', myPageRoutes);
  app.route('/api/account', accountRoutes);
  app.route('/api/follows', followRoutes);
  app.route('/api/instance/plugins', pluginAdminRoutes);

  app.route('/api/blogs', appearanceRoutes);
  app.route('/api/blogs', blogContactRoutes);
  app.route('/api/blogs', blogReactionRoutes);
  app.route('/api/blogs', blogExportRoutes);
  app.route('/api/blogs', blogRoutes);
  app.route('/api/blogs', orgBlogRoutes);
  app.route('/api/org-invitations', orgInvitationRoutes);
  app.route('/api/posts', postRoutes);
  app.route('/api/assets', assetRoutes);
  app.route('/api/uploads', uploadRoutes);
  app.route('/api/settings', settingsRoutes);
  app.route('/api/notifications', notificationRoutes);
  app.route('/api/admin/moderation', adminModerationRoutes);
  app.route('/api/admin', adminRoutes);
  app.route('/api/moderation', moderationRoutes);
  app.route('/api', registrationRoutes);
  app.route('/api/public', publicApiRoutes);
  app.route('/api/site/contact', siteContactRoutes);
  app.route('/api/site', siteRoutes);
  app.route('/api/contact', contactRoutes);
  app.route('/api/reactions', reactionRoutes);
  app.route('/api/themes', themeRoutes);
  app.route('/media/site', siteMediaRoutes);
  app.route('/media', mediaRoutes);
  app.route('/og', ogpRoutes);
  app.route('/', feedRoutes);
  // Registered after the routers above so their public routes keep precedence.
  app.route('/api/posts', postAgentRoutes);
  app.route('/api/blogs', agentPolicyRoutes);
  app.route('/api/suggestions', suggestionRoutes);
  app.route('/api/agents', agentRoutes);
  app.route('/oauth', oauthRoutes);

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
  const worker = createServerWorker({ app, services: app.servicesFor });
  const host = pluginHostFor(options.plugins);
  return Object.assign(worker, {
    /**
     * Who should answer a request: 'server' (this app), 'soft' (a plugin may answer; on 404
     * hand it to the web frontend) or null (the web frontend).
     */
    route(request: Request): 'server' | 'soft' | null {
      if (isServerPath(new URL(request.url).pathname)) return 'server';
      const match = host.match(request);
      if (!match) return null;
      return match.kind === 'path' ? 'server' : 'soft';
    },
  });
};
