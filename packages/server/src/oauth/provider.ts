import type {
  OAuthHelpers,
  OAuthProvider,
  OAuthProviderOptions,
} from '@cloudflare/workers-oauth-provider';
import { AGENT_SCOPES, agentPrincipal, parseAgentGrantProps, type Services } from '@m-ai-blog/core';
import type { ServerEnv } from '../env.ts';
import { rateLimitResponse } from '../http.ts';
import { createBurstLimiter } from '../mcp/rate-limit.ts';
import { buildMcpServer } from '../mcp/server.ts';
import { isPublicDeployment } from '../services.ts';

/**
 * Loaded lazily: the package imports `cloudflare:workers` at the top level, which would break
 * Waku's static generation (Node) if it sat in the eagerly loaded server entry.
 */
export const loadOAuthLib = () => import('@cloudflare/workers-oauth-provider');
const loadMcpLib = () => import('agents/mcp/server');

export const MCP_PATH = '/mcp';
export const AUTHORIZE_PATH = '/oauth/authorize';
export const TOKEN_PATH = '/oauth/token';
export const REGISTER_PATH = '/oauth/register';
export const CONSENT_PAGE_PATH = '/dashboard/agents/consent';

/** Canonical origin: BETTER_AUTH_URL when set, else the request's own origin (local dev). */
export function publicOrigin(env: ServerEnv, requestUrl: string): string {
  if (env.BETTER_AUTH_URL) {
    try {
      return new URL(env.BETTER_AUTH_URL).origin;
    } catch {
      // fall through to the request origin
    }
  }
  return new URL(requestUrl).origin;
}

/** Whether an MCP POST body (a JSON-RPC message or batch) calls a tool. */
async function carriesToolCall(request: Request): Promise<boolean> {
  try {
    const body: unknown = await request.clone().json();
    return (Array.isArray(body) ? body : [body]).some(
      (m) =>
        typeof m === 'object' && m !== null && (m as { method?: unknown }).method === 'tools/call',
    );
  } catch {
    return false;
  }
}

type Handler = {
  fetch(request: Request, env: ServerEnv, ctx: ExecutionContext): Promise<Response>;
};

const notConfigured: Handler = {
  fetch: async () => new Response('not configured', { status: 500 }),
};

export function providerOptions(
  origin: string,
  handlers: { api: Handler; fallback: Handler } = { api: notConfigured, fallback: notConfigured },
): OAuthProviderOptions<ServerEnv> {
  return {
    apiRoute: MCP_PATH,
    apiHandler: handlers.api,
    defaultHandler: handlers.fallback,
    authorizeEndpoint: AUTHORIZE_PATH,
    tokenEndpoint: TOKEN_PATH,
    clientRegistrationEndpoint: REGISTER_PATH,
    scopesSupported: [...AGENT_SCOPES],
    requiredScopes: ['posts:read'],
    accessTokenTTL: 60 * 60,
    refreshTokenTTL: 30 * 24 * 60 * 60,
    resourceMetadata: {
      resource: `${origin}${MCP_PATH}`,
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
      resource_name: 'mAIblog MCP',
    },
  };
}

/** OAuth helpers outside the provider's own request path (connection list, revoke). */
export async function oauthHelpers(env: ServerEnv, origin: string): Promise<OAuthHelpers> {
  if (env.OAUTH_PROVIDER) return env.OAUTH_PROVIDER;
  const { getOAuthApi } = await loadOAuthLib();
  return getOAuthApi(providerOptions(origin), env);
}

export interface ServerWorkerOptions {
  /** The Hono app that serves everything except the OAuth protocol endpoints and /mcp. */
  app: {
    fetch(request: Request, env: ServerEnv, ctx: ExecutionContext): Response | Promise<Response>;
  };
  services(env: ServerEnv): Services;
}

/**
 * Entry for every server path: OAuth metadata / token / registration endpoints and the
 * bearer-protected /mcp are handled by workers-oauth-provider; the rest goes to the Hono app.
 */
export function createServerWorker(options: ServerWorkerOptions) {
  const providers = new WeakMap<object, Map<string, OAuthProvider<ServerEnv>>>();

  const api: Handler = {
    async fetch(request, env, ctx) {
      const grant = parseAgentGrantProps((ctx as ExecutionContext & { props?: unknown }).props);
      if (!grant) return Response.json({ error: 'invalid_token' }, { status: 401 });
      const origin = publicOrigin(env, request.url);
      const services = options.services(env);
      const user = await services.context.repo.getUser(grant.userId);
      if (!user || user.status !== 'active') {
        return Response.json({ error: 'invalid_token' }, { status: 401 });
      }
      // Burst limits per connection. Tool calls are counted by the tool layer (which answers
      // with a structured tool error); every other MCP request counts here and gets HTTP 429.
      const limiter = createBurstLimiter(env, {
        kv: services.context.kv,
        clock: services.context.clock,
        publicDeployment: isPublicDeployment(env.BETTER_AUTH_URL),
      });
      if (request.method === 'POST' && !(await carriesToolCall(request))) {
        const outcome = await limiter.take('calls', {
          userId: grant.userId,
          clientId: grant.clientId,
        });
        if (!outcome.ok) {
          await services.agentQuotas.recordExceeded(
            agentPrincipal(grant.userId, grant.clientId),
            null,
            outcome.details,
            { tool: 'mcp_request' },
          );
          return rateLimitResponse(outcome.details);
        }
      }
      const { createMcpHandler } = await loadMcpLib();
      const handler = createMcpHandler(() => buildMcpServer({ services, grant, origin, limiter }), {
        route: MCP_PATH,
        onerror: (error) => console.error('mcp', error),
      });
      return handler(request, env, ctx);
    },
  };
  const fallback: Handler = {
    fetch: async (request, env, ctx) => options.app.fetch(request, env, ctx),
  };

  const providerFor = async (env: ServerEnv, origin: string): Promise<OAuthProvider<ServerEnv>> => {
    let byOrigin = providers.get(env);
    if (!byOrigin) {
      byOrigin = new Map();
      providers.set(env, byOrigin);
    }
    let provider = byOrigin.get(origin);
    if (!provider) {
      const { OAuthProvider } = await loadOAuthLib();
      provider = new OAuthProvider<ServerEnv>(providerOptions(origin, { api, fallback }));
      byOrigin.set(origin, provider);
    }
    return provider;
  };

  return {
    async fetch(request: Request, env: ServerEnv, ctx: ExecutionContext): Promise<Response> {
      const provider = await providerFor(env, publicOrigin(env, request.url));
      return provider.fetch(request, env, ctx);
    },
  };
}
