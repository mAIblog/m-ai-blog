import {
  AgentToolRegistry,
  createServices,
  HookBus,
  type Renderer,
  type ServiceConfig,
  type Services,
} from '@m-ai-blog/core';
import { createDb, createRepository } from '@m-ai-blog/db';
import {
  d1PluginDatabase,
  PluginHost,
  type AnyPlugin,
  type PluginDatabase,
  type PluginRuntime,
} from '@m-ai-blog/plugin-sdk';
import { cloudflareJobQueue, r2BlobStore } from './adapters.ts';
import { isPublicDeployment } from './deployment.ts';
import { emailDelivers } from './email.ts';
import type { ServerEnv } from './env.ts';
import { attachOgpHooks } from './ogp.ts';
import { createMarkdownRenderer } from './renderer.ts';
import { turnstileKeysOf } from './turnstile.ts';

export { isPublicDeployment } from './deployment.ts';

export interface ServiceOptions {
  renderer?: Renderer;
  hooks?: HookBus;
  config?: Partial<ServiceConfig>;
  /** Plugin MCP tools. */
  agentTools?: AgentToolRegistry;
  /** Native plugins built into the deployment (mai.config.ts). */
  plugins?: readonly AnyPlugin[];
}

const NO_PLUGINS: readonly AnyPlugin[] = [];
const hosts = new WeakMap<readonly AnyPlugin[], PluginHost>();
const runtimes = new WeakMap<Services, PluginRuntime>();

export function pluginHostFor(plugins: readonly AnyPlugin[] = NO_PLUGINS): PluginHost {
  let host = hosts.get(plugins);
  if (!host) {
    host = new PluginHost(plugins);
    hosts.set(plugins, host);
  }
  return host;
}

/** The plugin runtime bound to these services, if any. */
export const pluginRuntimeOf = (services: Services): PluginRuntime | null =>
  runtimes.get(services) ?? null;

export const canonicalOrigin = (env: ServerEnv): string | null => {
  if (!env.BETTER_AUTH_URL) return null;
  try {
    return new URL(env.BETTER_AUTH_URL).origin;
  } catch {
    return null;
  }
};

/** The Turnstile site key when contact forms can verify (see turnstileKeysOf); they fail closed. */
export const turnstileSiteKeyOf = (
  env: Pick<ServerEnv, 'TURNSTILE_SITE_KEY' | 'TURNSTILE_SECRET_KEY' | 'BETTER_AUTH_URL'>,
): string | null => turnstileKeysOf(env)?.siteKey ?? null;

/**
 * The first sign-up may skip BOOTSTRAP_TOKEN only on a loopback origin that also opts in with
 * ALLOW_INSECURE_LOCAL_BOOTSTRAP=true (local development). Everything else needs the token.
 */
export function requiresBootstrapToken(env: {
  BETTER_AUTH_URL?: string;
  ALLOW_INSECURE_LOCAL_BOOTSTRAP?: string;
}): boolean {
  return !(
    env.ALLOW_INSECURE_LOCAL_BOOTSTRAP === 'true' && !isPublicDeployment(env.BETTER_AUTH_URL)
  );
}

/** Connects plugins to already built services (buildServices does this; tests call it directly). */
export function attachPlugins(
  services: Services,
  input: {
    plugins: readonly AnyPlugin[];
    db: PluginDatabase;
    env?: Record<string, unknown>;
    origin?: string | null;
  },
): PluginRuntime {
  const runtime = pluginHostFor(input.plugins).bind({
    env: input.env ?? {},
    db: input.db,
    services,
    origin: input.origin ?? null,
  });
  runtimes.set(services, runtime);
  return runtime;
}

export function buildServices(env: ServerEnv, options: ServiceOptions = {}): Services {
  const holder: { runtime: PluginRuntime | null } = { runtime: null };
  const services = createServices({
    repo: createRepository(createDb(env.DB)),
    renderer:
      options.renderer ??
      createMarkdownRenderer({
        internalOrigins: env.BETTER_AUTH_URL ? [env.BETTER_AUTH_URL] : [],
        plugins: async () => (holder.runtime ? holder.runtime.markdownPlugins() : []),
        fences: async () => (holder.runtime ? holder.runtime.fenceRenderers() : []),
      }),
    hooks: options.hooks ?? new HookBus(),
    blobs: env.MEDIA ? r2BlobStore(env.MEDIA) : null,
    jobs: env.JOBS ? cloudflareJobQueue(env.JOBS) : null,
    kv: env.KV ?? null,
    agentTools: options.agentTools ?? new AgentToolRegistry(),
    config: {
      ...(env.PUBLISH_MODE === 'immediate' && { publishMode: 'immediate' as const }),
      previewSecret: env.PREVIEW_SECRET ?? env.BETTER_AUTH_SECRET ?? null,
      bootstrapToken: env.BOOTSTRAP_TOKEN?.trim() || null,
      requireBootstrapToken: requiresBootstrapToken(env),
      requireVerifiedEmail: emailDelivers(env),
      contactCaptchaSiteKey: turnstileSiteKeyOf(env),
      // Local development prints contact mail to the console (without the message).
      contactEmailAvailable: emailDelivers(env) || !isPublicDeployment(env.BETTER_AUTH_URL),
      ...options.config,
    },
  });
  if (options.plugins && options.plugins.length > 0) {
    holder.runtime = attachPlugins(services, {
      plugins: options.plugins,
      db: d1PluginDatabase(env.DB),
      env: env as unknown as Record<string, unknown>,
      origin: canonicalOrigin(env),
    });
  }
  attachOgpHooks(services, env);
  return services;
}
