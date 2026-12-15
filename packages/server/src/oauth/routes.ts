import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';
import {
  AGENT_SCOPES,
  DEFAULT_AGENT_SCOPES,
  isAgentScope,
  type AgentGrantProps,
  type AgentScope,
} from '@m-ai-blog/core';
import { Hono, type Context } from 'hono';
import { requireWebSession, principalOf } from '../middleware/principal.ts';
import type { AppEnv } from '../types.ts';
import { CONSENT_PAGE_PATH, loadOAuthLib, oauthHelpers, publicOrigin } from './provider.ts';

const CONSENT_TTL_SECONDS = 10 * 60;
const MAX_CLIENT_LOOKUPS = 50;
export const AGENT_FALLBACK_NAME = 'AI エージェント';
const consentKey = (handle: string) => `mb-consent:${handle}`;

interface StoredConsent {
  userId: string;
  details: ConsentDescription;
}

const formText = (value: unknown): string => (typeof value === 'string' ? value : '');

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const errorPage = (message: string, status: 400 | 401 = 400): Response =>
  new Response(
    `<!doctype html><meta charset="utf-8"><title>認可エラー</title><h1>認可できませんでした</h1><p>${escapeHtml(message)}</p><p><a href="/dashboard/agents">接続中のエージェントへ</a></p>`,
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "frame-ancestors 'none'",
      },
    },
  );

async function authorizationFailure(error: unknown): Promise<Response> {
  const { AuthorizationError, CimdFetchError } = await loadOAuthLib();
  if (error instanceof AuthorizationError && error.redirectTo) {
    return Response.redirect(error.redirectTo, 302);
  }
  if (error instanceof AuthorizationError) return errorPage(error.description);
  if (error instanceof CimdFetchError) return errorPage('このアプリの情報を確認できませんでした。');
  throw error;
}

const helpersOf = (c: Context<AppEnv>) => oauthHelpers(c.env, publicOrigin(c.env, c.req.url));

/** /oauth/authorize: Better Auth session -> consent page (Waku) -> completeAuthorization. */
export const oauthRoutes = new Hono<AppEnv>()
  .get('/authorize', async (c) => {
    const principal = c.get('principal');
    if (!principal || principal.via !== 'session') {
      const url = new URL(c.req.url);
      return c.redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`, 302);
    }
    const helpers = await helpersOf(c);
    try {
      const authRequest = await helpers.parseAuthRequest(c.req.raw);
      const details = await helpers.describeConsent(authRequest);
      const consent = await helpers.beginConsent(authRequest);
      const stored: StoredConsent = { userId: principal.userId, details };
      await c.env.OAUTH_KV.put(consentKey(consent.handle), JSON.stringify(stored), {
        expirationTtl: CONSENT_TTL_SECONDS,
      });
      const headers = new Headers(consent.headers);
      headers.set('Location', `${CONSENT_PAGE_PATH}?handle=${encodeURIComponent(consent.handle)}`);
      return new Response(null, { status: 302, headers });
    } catch (error) {
      return authorizationFailure(error);
    }
  })
  .post('/authorize', async (c) => {
    const principal = c.get('principal');
    if (!principal || principal.via !== 'session') return errorPage('ログインが必要です。', 401);
    const form = await c.req.formData();
    const handle = formText(form.get('handle'));
    const raw = handle ? await c.env.OAUTH_KV.get(consentKey(handle)) : null;
    const stored = raw ? (JSON.parse(raw) as StoredConsent) : null;
    if (!stored || stored.userId !== principal.userId) {
      return errorPage(
        '同意画面の有効期限が切れました。エージェントからもう一度接続してください。',
      );
    }
    const helpers = await helpersOf(c);
    try {
      if (form.get('decision') !== 'approve') {
        const denied = await helpers.denyConsent(c.req.raw, handle);
        await c.env.OAUTH_KV.delete(consentKey(handle));
        return new Response(null, { status: 302, headers: denied.headers });
      }
      const scopes = [
        ...new Set<AgentScope>([
          'posts:read',
          ...form.getAll('scope').map(String).filter(isAgentScope),
        ]),
      ];
      const requested = new Set(form.getAll('blog_id').map(String));
      const mine = await c.var.services.blogs.listMyBlogs(principal);
      const blogIds = mine.filter((b) => requested.has(b.blog.id)).map((b) => b.blog.id);
      if (blogIds.length === 0) return errorPage('対象のブログを 1 つ以上選んでください。');

      const approved = await helpers.approveConsent(c.req.raw, handle, { scope: scopes });
      const clientId = approved.request.clientId;
      const props: AgentGrantProps = { userId: principal.userId, clientId, blogIds, scopes };
      const { redirectTo } = await helpers.completeAuthorization({
        request: approved.request,
        userId: principal.userId,
        scope: scopes,
        props,
        metadata: {
          clientName: stored.details.clientName,
          redirectHost: stored.details.redirectHost,
          blogIds,
          scopes,
        },
      });
      await c.env.OAUTH_KV.delete(consentKey(handle));
      await c.var.services.agentPolicies.recordConnection(principal, {
        clientId,
        blogIds,
        scopes,
        action: 'connect',
      });
      const headers = new Headers(approved.headers);
      headers.set('Location', redirectTo);
      return new Response(null, { status: 302, headers });
    } catch (error) {
      return authorizationFailure(error);
    }
  });

interface GrantMetadata {
  clientName?: string;
  redirectHost?: string;
  blogIds?: string[];
}

/** /api/agents: consent details for the Waku page, connected agents, revoke. */
export const agentRoutes = new Hono<AppEnv>()
  .use(requireWebSession())
  .get('/consent/:handle', async (c) => {
    const principal = principalOf(c);
    const raw = await c.env.OAUTH_KV.get(consentKey(c.req.param('handle')));
    const stored = raw ? (JSON.parse(raw) as StoredConsent) : null;
    if (!stored || stored.userId !== principal.userId) {
      return c.json({ error: 'not_found', message: 'consent request expired' }, 404);
    }
    const blogs = await c.var.services.blogs.listMyBlogs(principal);
    const requested = stored.details.scope.filter(isAgentScope);
    return c.json({
      client: {
        id: stored.details.clientId,
        name: stored.details.clientName,
        domain: stored.details.clientDomain ?? null,
        uri: stored.details.clientUri ?? null,
        redirectHost: stored.details.redirectHost,
        redirectIsLoopback: stored.details.redirectIsLoopback,
      },
      requestedScopes: requested,
      scopes: AGENT_SCOPES,
      // posts:publish and posts:expedite are never pre-checked, even when the client asks.
      defaultScopes: (requested.length > 0 ? requested : DEFAULT_AGENT_SCOPES).filter(
        (s) => s !== 'posts:publish' && s !== 'posts:expedite',
      ),
      blogs: blogs.map((b) => ({
        id: b.blog.id,
        title: b.blog.title,
        handle: b.actor.handle,
        role: b.role,
      })),
    });
  })
  // Display names (client_name) for agent client IDs recorded on revisions and suggestions.
  .get('/clients', async (c) => {
    const ids = [...new Set(c.req.queries('id') ?? [])]
      .filter((id) => id.length > 0 && id.length <= 512)
      .slice(0, MAX_CLIENT_LOOKUPS);
    const helpers = await helpersOf(c);
    const entries = await Promise.all(
      ids.map(async (id) => {
        const client = await helpers.lookupClient(id).catch(() => null);
        return [id, client?.clientName || AGENT_FALLBACK_NAME] as const;
      }),
    );
    return c.json({ clients: Object.fromEntries(entries) });
  })
  // Daily agent quotas of the signed-in user: limits, usage of all agents and per connection.
  .get('/usage', async (c) => c.json(await c.var.services.agentQuotas.usage(principalOf(c))))
  .get('/connections', async (c) => {
    const principal = principalOf(c);
    const helpers = await helpersOf(c);
    const grants = [];
    let cursor: string | undefined;
    do {
      const page = await helpers.listUserGrants(principal.userId, { cursor, limit: 100 });
      grants.push(...page.items);
      cursor = page.cursor;
    } while (cursor && grants.length < 1000);
    const connections = await Promise.all(
      grants.map(async (grant) => {
        const metadata = (grant.metadata ?? {}) as GrantMetadata;
        const client = await helpers.lookupClient(grant.clientId).catch(() => null);
        return {
          grantId: grant.id,
          clientId: grant.clientId,
          clientName: client?.clientName ?? metadata.clientName ?? grant.clientId,
          redirectHost: metadata.redirectHost ?? null,
          scopes: grant.scope,
          blogIds: metadata.blogIds ?? [],
          createdAt: new Date(grant.createdAt * 1000).toISOString(),
          expiresAt: grant.expiresAt ? new Date(grant.expiresAt * 1000).toISOString() : null,
        };
      }),
    );
    connections.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return c.json({ connections });
  })
  .delete('/connections/:grantId', async (c) => {
    const principal = principalOf(c);
    const helpers = await helpersOf(c);
    const grantId = c.req.param('grantId');
    const page = await helpers.listUserGrants(principal.userId, { limit: 1000 });
    const grant = page.items.find((g) => g.id === grantId);
    if (!grant) return c.json({ error: 'not_found' }, 404);
    await helpers.revokeGrant(grantId, principal.userId);
    const metadata = (grant.metadata ?? {}) as GrantMetadata;
    await c.var.services.agentPolicies.recordConnection(principal, {
      clientId: grant.clientId,
      blogIds: metadata.blogIds ?? [],
      scopes: grant.scope.filter(isAgentScope),
      action: 'revoke',
    });
    return c.body(null, 204);
  });
