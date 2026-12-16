import { fsRouter } from 'waku';
import adapter from 'waku/adapters/cloudflare';
import { createServer, handleQueue, type ServerEnv } from '@m-ai-blog/server';
import type { JobMessage } from '@m-ai-blog/core';
import { plugins, servicesFor } from './lib/runtime.ts';
import { robotsDirective } from './lib/seo.ts';

const server = createServer({ plugins, services: servicesFor });

export default adapter(fsRouter(import.meta.glob('./pages/**/*.{tsx,ts}')), {
  middlewareFns: [
    () => async (c, next) => {
      const { pathname } = new URL(c.req.url);
      const route = server.route(c.req.raw);
      if (route) {
        const response = await server.fetch(
          c.req.raw,
          c.env as ServerEnv,
          c.executionCtx as unknown as ExecutionContext,
        );
        // 'soft': a plugin may answer a page URL (e.g. ActivityPub content negotiation);
        // when it does not, the page is rendered as usual.
        if (route === 'server' || response.status !== 404) return response;
      }
      await next();
      // The OAuth consent screen and the rest of the dashboard must never be framed.
      // (frame-ancestors only. A script-src / connect-src added later must allow
      // https://static.cloudflareinsights.com and https://cloudflareinsights.com for Web Analytics.)
      if (pathname.startsWith('/dashboard')) {
        c.res.headers.set('X-Frame-Options', 'DENY');
        c.res.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
      }
      // Account pages, forms, old revisions and 404s stay out of search results (also <meta robots>).
      const robots = robotsDirective(pathname, c.res.status);
      if (robots && !c.res.headers.has('X-Robots-Tag')) c.res.headers.set('X-Robots-Tag', robots);
      if (pathname.startsWith('/preview/')) {
        c.res.headers.set('X-Robots-Tag', 'noindex, nofollow');
        c.res.headers.set('Referrer-Policy', 'no-referrer');
        c.res.headers.set('Cache-Control', 'private, no-store');
      }
      // Public pages have an ActivityPub form too: caches must key on Accept.
      if (pathname.startsWith('/@')) c.res.headers.append('Vary', 'Accept');
    },
  ],
  handlers: {
    // Receives both the job queue and the federation queue (dispatched by queue name).
    async queue(batch: MessageBatch<JobMessage>, env: ServerEnv): Promise<void> {
      await handleQueue(batch, env, { plugins, services: servicesFor });
    },
  } satisfies ExportedHandler<ServerEnv, JobMessage>,
});
