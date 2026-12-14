import {
  AgentToolRegistry,
  createServices,
  HookBus,
  type Renderer,
  type ServiceConfig,
  type Services,
} from '@m-ai-blog/core';
import { createDb, createRepository } from '@m-ai-blog/db';
import { cloudflareJobQueue, r2BlobStore } from './adapters.ts';
import type { ServerEnv } from './env.ts';
import { createMarkdownRenderer } from './renderer.ts';

export interface ServiceOptions {
  renderer?: Renderer;
  hooks?: HookBus;
  config?: Partial<ServiceConfig>;
  /** Plugin MCP tools. */
  agentTools?: AgentToolRegistry;
}

export function buildServices(env: ServerEnv, options: ServiceOptions = {}): Services {
  return createServices({
    repo: createRepository(createDb(env.DB)),
    renderer:
      options.renderer ??
      createMarkdownRenderer({
        internalOrigins: env.BETTER_AUTH_URL ? [env.BETTER_AUTH_URL] : [],
      }),
    hooks: options.hooks ?? new HookBus(),
    blobs: env.MEDIA ? r2BlobStore(env.MEDIA) : null,
    jobs: env.JOBS ? cloudflareJobQueue(env.JOBS) : null,
    agentTools: options.agentTools ?? new AgentToolRegistry(),
    config: {
      ...(env.PUBLISH_MODE === 'immediate' && { publishMode: 'immediate' as const }),
      previewSecret: env.PREVIEW_SECRET ?? env.BETTER_AUTH_SECRET ?? null,
      ...options.config,
    },
  });
}
