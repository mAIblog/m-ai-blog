import { fsRouter } from 'waku';
import adapter from 'waku/adapters/cloudflare';
import { createApp, handleQueue, isServerPath, type ServerEnv } from '@m-ai-blog/server';
import type { JobMessage } from '@m-ai-blog/core';

const serverApp = createApp();

export default adapter(fsRouter(import.meta.glob('./pages/**/*.{tsx,ts}')), {
  middlewareFns: [
    () => async (c, next) => {
      if (!isServerPath(new URL(c.req.url).pathname)) {
        await next();
        return;
      }
      return serverApp.fetch(c.req.raw, c.env as ServerEnv, c.executionCtx);
    },
  ],
  handlers: {
    async queue(batch: MessageBatch<JobMessage>, env: ServerEnv): Promise<void> {
      await handleQueue(batch, env);
    },
  } satisfies ExportedHandler<ServerEnv, JobMessage>,
});
