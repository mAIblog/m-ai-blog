import { fsRouter } from 'waku';
import adapter from 'waku/adapters/cloudflare';
import { createServer, handleQueue, isServerPath, type ServerEnv } from '@m-ai-blog/server';
import type { JobMessage } from '@m-ai-blog/core';

const server = createServer();

export default adapter(fsRouter(import.meta.glob('./pages/**/*.{tsx,ts}')), {
  middlewareFns: [
    () => async (c, next) => {
      const { pathname } = new URL(c.req.url);
      if (!isServerPath(pathname)) {
        await next();
        // The OAuth consent screen and the rest of the dashboard must never be framed.
        if (pathname.startsWith('/dashboard')) {
          c.res.headers.set('X-Frame-Options', 'DENY');
          c.res.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
        }
        if (pathname.startsWith('/preview/')) {
          c.res.headers.set('X-Robots-Tag', 'noindex, nofollow');
          c.res.headers.set('Referrer-Policy', 'no-referrer');
          c.res.headers.set('Cache-Control', 'private, no-store');
        }
        return;
      }
      return server.fetch(
        c.req.raw,
        c.env as ServerEnv,
        c.executionCtx as unknown as ExecutionContext,
      );
    },
  ],
  handlers: {
    async queue(batch: MessageBatch<JobMessage>, env: ServerEnv): Promise<void> {
      await handleQueue(batch, env);
    },
  } satisfies ExportedHandler<ServerEnv, JobMessage>,
});
