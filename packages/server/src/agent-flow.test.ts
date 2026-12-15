import { sessionPrincipal } from '@m-ai-blog/core';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { BUILTIN_TOOLS } from './mcp/tools.ts';
import { createHarness, createTestServer, type Harness } from './testing.ts';

// End-to-end: DCR -> /oauth/authorize (session + consent) -> token (PKCE) -> MCP over HTTP.

let h: Harness;
let server: ReturnType<typeof createTestServer>;
let blogId: string;
let otherBlogId: string;

const REDIRECT_URI = 'http://localhost:9999/callback';

beforeEach(async () => {
  h = createHarness({ previewSecret: 'test-preview-secret' });
  const alice = h.addUser('alice');
  blogId = (
    await h.services.blogs.createUserBlog(alice, { handle: 'alice', displayName: 'A', title: 'A' })
  ).blog.id;
  otherBlogId = (
    await h.services.blogs.createOrgBlog(alice, { handle: 'team', displayName: 'T', title: 'T' })
  ).blog.id;
  server = createTestServer(h);
});

afterEach(() => h.database.close());

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

const cookiesOf = (res: Response): string =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');

async function register(): Promise<string> {
  const res = await server.fetch(`${server.origin}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Test Agent',
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

async function authorize(
  clientId: string,
  options: { scopes: string[]; grant: string[]; blogIds: string[]; deny?: boolean },
) {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
  );
  const url = new URL('/oauth/authorize', server.origin);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: options.scopes.join(' '),
    state: 'state-123',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: `${server.origin}/mcp`,
  }).toString();

  const anonymous = await server.fetch(url);
  expect(anonymous.status).toBe(302);
  expect(anonymous.headers.get('Location')).toMatch(/^\/login\?next=%2Foauth%2Fauthorize/);

  const start = await server.fetch(url, { headers: { 'x-test-user': 'alice' } });
  expect(start.status).toBe(302);
  const location = new URL(start.headers.get('Location') ?? '', server.origin);
  expect(location.pathname).toBe('/dashboard/agents/consent');
  const handle = location.searchParams.get('handle') ?? '';
  const cookie = cookiesOf(start);

  const consent = await server.fetch(`${server.origin}/api/agents/consent/${handle}`, {
    headers: { 'x-test-user': 'alice' },
  });
  expect(consent.status).toBe(200);
  const view = (await consent.json()) as {
    client: { name: string; redirectHost: string; redirectIsLoopback: boolean };
    defaultScopes: string[];
    blogs: Array<{ id: string }>;
  };
  expect(view.client).toMatchObject({ name: 'Test Agent', redirectHost: 'localhost' });
  expect(view.client.redirectIsLoopback).toBe(true);
  expect(view.defaultScopes).not.toContain('posts:publish');
  expect(view.defaultScopes).not.toContain('posts:expedite');
  expect(view.blogs.map((b) => b.id).toSorted()).toEqual([blogId, otherBlogId].toSorted());

  const form = new URLSearchParams({ handle, decision: options.deny ? 'deny' : 'approve' });
  for (const s of options.grant) form.append('scope', s);
  for (const b of options.blogIds) form.append('blog_id', b);
  const done = await server.fetch(`${server.origin}/oauth/authorize`, {
    method: 'POST',
    headers: {
      'x-test-user': 'alice',
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: cookie,
    },
    body: form,
  });
  expect(done.status).toBe(302);
  const callback = new URL(done.headers.get('Location') ?? '');
  expect(callback.origin + callback.pathname).toBe(REDIRECT_URI);
  expect(callback.searchParams.get('state')).toBe('state-123');
  return { callback, verifier };
}

async function exchange(clientId: string, code: string, verifier: string) {
  const res = await server.fetch(`${server.origin}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${server.origin}/mcp`,
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { access_token: string; scope: string; refresh_token?: string };
}

async function connect(token: string) {
  const client = new Client({ name: 'vitest', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', server.origin), {
    fetch: server.fetch,
    authProvider: { token: async () => token },
  });
  await client.connect(transport);
  return client;
}

const parse = (result: unknown): Record<string, unknown> => {
  const content = (result as { content: Array<{ type: string; text: string }> }).content;
  return JSON.parse(content[0]?.text ?? 'null') as Record<string, unknown>;
};

async function connectedAgent(grant: string[], blogIds = [blogId]) {
  const clientId = await register();
  const { callback, verifier } = await authorize(clientId, {
    scopes: ['posts:read', 'drafts:write', 'review:request', 'posts:publish', 'posts:expedite'],
    grant,
    blogIds,
  });
  const token = await exchange(clientId, callback.searchParams.get('code') ?? '', verifier);
  return { clientId, token, client: await connect(token.access_token) };
}

describe('OAuth discovery', () => {
  it('publishes protected resource and authorization server metadata', async () => {
    const resource = await server.fetch(
      `${server.origin}/.well-known/oauth-protected-resource/mcp`,
    );
    expect(await resource.json()).toMatchObject({
      resource: 'http://localhost:3000/mcp',
      authorization_servers: ['http://localhost:3000'],
    });
    const as = (await (
      await server.fetch(`${server.origin}/.well-known/oauth-authorization-server`)
    ).json()) as Record<string, unknown>;
    expect(as).toMatchObject({
      authorization_endpoint: 'http://localhost:3000/oauth/authorize',
      token_endpoint: 'http://localhost:3000/oauth/token',
      registration_endpoint: 'http://localhost:3000/oauth/register',
    });
    expect(as.code_challenge_methods_supported).toContain('S256');
    expect(as.scopes_supported).toContain('posts:publish');
  });

  it('challenges unauthenticated MCP requests', async () => {
    const res = await server.fetch(`${server.origin}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain('resource_metadata=');
  });
});

describe('agent connection', () => {
  it('runs DCR -> authorize -> token -> MCP create_draft -> request_review', async () => {
    const { client, token, clientId } = await connectedAgent([
      'posts:read',
      'drafts:write',
      'review:request',
    ]);
    expect(token.scope.split(' ').toSorted()).toEqual(
      ['drafts:write', 'posts:read', 'review:request'].toSorted(),
    );

    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).toSorted()).toEqual(
      BUILTIN_TOOLS.map((t) => t.name).toSorted(),
    );
    const publishTool = tools.tools.find((t) => t.name === 'publish');
    expect(publishTool?.annotations?.destructiveHint).toBe(true);
    expect(tools.tools.find((t) => t.name === 'get_post')?.annotations?.readOnlyHint).toBe(true);

    const blogs = parse(await client.callTool({ name: 'list_blogs', arguments: {} }));
    expect((blogs.blogs as Array<{ id: string }>).map((b) => b.id)).toEqual([blogId]);
    expect(blogs.untrusted_content_notice).toBeTypeOf('string');

    const created = parse(
      await client.callTool({
        name: 'create_draft',
        arguments: { blog_id: blogId, title: 'From MCP', body_md: '# Hi\n\nDraft body.' },
      }),
    ) as { post: { id: string; head_revision_id: string } };
    const revision = await h.services.context.repo.getRevision(created.post.head_revision_id);
    expect(revision).toMatchObject({ authorKind: 'agent', agentClientId: clientId });

    const reviewed = parse(
      await client.callTool({
        name: 'request_review',
        arguments: {
          revision_id: created.post.head_revision_id,
          note: 'please check',
          change_note: 'first version',
          change_kind: 'major',
        },
      }),
    ) as { post: { status: string } };
    expect(reviewed.post.status).toBe('awaiting_approval');

    const audit = h.database.sqlite
      .prepare("SELECT action, agent_client_id FROM audit_log WHERE action = 'post.request_review'")
      .all();
    expect(audit).toEqual([{ action: 'post.request_review', agent_client_id: clientId }]);

    // The human approve endpoint stays closed to agent tokens.
    expect(tools.tools.some((t) => t.name === 'approve')).toBe(false);
    await client.close();
  });

  it('rejects tools outside the granted scopes and blogs', async () => {
    const { client } = await connectedAgent(['posts:read'], [blogId]);
    const denied = await client.callTool({
      name: 'create_draft',
      arguments: { blog_id: blogId, title: 'x', body_md: 'y' },
    });
    expect(denied.isError).toBe(true);
    expect(parse(denied)).toMatchObject({
      error: 'forbidden',
      details: { reason: 'insufficient_scope', requiredScope: 'drafts:write' },
    });
    await client.close();

    const writer = await connectedAgent(['posts:read', 'drafts:write'], [blogId]);
    const otherBlog = await writer.client.callTool({
      name: 'create_draft',
      arguments: { blog_id: otherBlogId, title: 'x', body_md: 'y' },
    });
    expect(otherBlog.isError).toBe(true);
    expect(parse(otherBlog)).toMatchObject({ details: { reason: 'blog_not_granted' } });
    await writer.client.close();
  });

  it('publishes only with posts:publish and an enabling blog policy', async () => {
    const { client } = await connectedAgent(['posts:read', 'drafts:write', 'posts:publish']);
    const created = parse(
      await client.callTool({
        name: 'create_draft',
        arguments: {
          blog_id: blogId,
          title: 'Auto',
          body_md: 'body',
          frontmatter: { topics: ['cloudflare'] },
        },
      }),
    ) as { post: { id: string; head_revision_id: string } };
    const args = { revision_id: created.post.head_revision_id };

    const disabled = await client.callTool({ name: 'publish', arguments: args });
    expect(parse(disabled)).toMatchObject({
      details: { reason: 'agent_policy', rule: 'disabled' },
    });

    await h.services.agentPolicies.update(sessionPrincipal('alice'), blogId, {
      autoPublishEnabled: true,
      dailyLimit: 1,
      graceMinutes: 30,
    });
    const ok = parse(await client.callTool({ name: 'publish', arguments: args })) as {
      post: { status: string };
      scheduled_at: string;
    };
    expect(ok.post.status).toBe('scheduled');
    expect(new Date(ok.scheduled_at).getTime() - h.clock.now().getTime()).toBe(30 * 60_000);
    await client.close();
  });

  it('expedites delivery over MCP only with posts:expedite, in two steps', async () => {
    const alice = sessionPrincipal('alice');
    const admin = h.addUser('admin', 'admin');
    await h.services.settings.updateInstanceGeneral(admin, { allowAgentExpedite: true });
    await h.services.agentPolicies.update(alice, blogId, {
      autoPublishEnabled: true,
      agentSitePublish: 'immediate',
      allowAgentExpedite: true,
    });
    const { client } = await connectedAgent(['posts:read', 'drafts:write', 'posts:publish']);
    const created = parse(
      await client.callTool({
        name: 'create_draft',
        arguments: { blog_id: blogId, title: 'Auto', body_md: 'body' },
      }),
    ) as { post: { id: string; head_revision_id: string } };
    const published = parse(
      await client.callTool({
        name: 'publish',
        arguments: { revision_id: created.post.head_revision_id },
      }),
    );
    expect(published).toMatchObject({
      post: { status: 'published', federation_state: 'pending' },
    });
    const denied = await client.callTool({
      name: 'deliver_now',
      arguments: { post_id: created.post.id },
    });
    expect(parse(denied)).toMatchObject({
      details: { reason: 'insufficient_scope', requiredScope: 'posts:expedite' },
    });
    await client.close();

    const fast = await connectedAgent(['posts:read', 'posts:expedite']);
    const first = parse(
      await fast.client.callTool({ name: 'deliver_now', arguments: { post_id: created.post.id } }),
    ) as { status: string; confirm_token: string; title: string };
    expect(first).toMatchObject({
      status: 'confirmation_required',
      title: 'Auto',
      revision_number: 1,
      destination_servers: 0,
    });
    const early = await fast.client.callTool({
      name: 'deliver_now',
      arguments: { post_id: created.post.id, confirm_token: first.confirm_token },
    });
    expect(parse(early)).toMatchObject({ details: { reason: 'too_soon' } });
    h.clock.current = new Date(h.clock.now().getTime() + 31_000);
    const done = parse(
      await fast.client.callTool({
        name: 'deliver_now',
        arguments: { post_id: created.post.id, confirm_token: first.confirm_token },
      }),
    );
    expect(done).toMatchObject({ status: 'delivered', post: { federation_state: 'delivered' } });
    await fast.client.close();
  });

  it('uploads assets, updates drafts and suggests edits over MCP', async () => {
    const { client } = await connectedAgent(['posts:read', 'drafts:write', 'assets:write']);
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

    const inline = parse(
      await client.callTool({
        name: 'upload_asset_inline',
        arguments: { blog_id: blogId, filename: 'a.png', mime: 'image/png', data_base64: png },
      }),
    ) as { markdown: string };
    expect(inline.markdown).toMatch(/^!\[.*\]\(.+\)$/);

    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    const ticket = parse(
      await client.callTool({
        name: 'request_upload_url',
        arguments: {
          blog_id: blogId,
          filename: 'b.png',
          mime: 'image/png',
          size: bytes.byteLength,
        },
      }),
    ) as { asset_id: string; upload_url: string };
    const put = await server.fetch(ticket.upload_url, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: bytes,
    });
    expect(put.status).toBeLessThan(300);
    const finalized = parse(
      await client.callTool({ name: 'finalize_asset', arguments: { asset_id: ticket.asset_id } }),
    ) as { asset_id: string; status: string };
    expect(finalized).toMatchObject({ asset_id: ticket.asset_id, status: 'ready' });

    const created = parse(
      await client.callTool({
        name: 'create_draft',
        arguments: { blog_id: blogId, title: 'T', body_md: 'Hello world.' },
      }),
    ) as { post: { id: string; head_revision_id: string } };
    const stale = await client.callTool({
      name: 'update_draft',
      arguments: {
        post_id: created.post.id,
        base_revision_id: crypto.randomUUID(),
        body_md: 'x',
      },
    });
    expect(stale.isError).toBe(true);
    const updated = parse(
      await client.callTool({
        name: 'update_draft',
        arguments: {
          post_id: created.post.id,
          base_revision_id: created.post.head_revision_id,
          body_md: `Hello world.\n\n${inline.markdown}\n`,
        },
      }),
    ) as { revision: { id: string; number: number } };
    expect(updated.revision.number).toBe(2);

    const suggested = parse(
      await client.callTool({
        name: 'suggest_edits',
        arguments: {
          revision_id: updated.revision.id,
          suggestions: [{ original_text: 'world', replacement: 'there', comment: 'friendlier' }],
        },
      }),
    ) as { suggestions: Array<{ id: string; status: string }> };
    expect(suggested.suggestions).toHaveLength(1);
    const accepted = await h.services.suggestions.accept(
      sessionPrincipal('alice'),
      suggested.suggestions[0]?.id ?? '',
    );
    expect(accepted.revision.bodyMd.startsWith('Hello there.')).toBe(true);
    await client.close();
  });

  it('lists and revokes connections', async () => {
    const { client } = await connectedAgent(['posts:read']);
    await client.close();
    const list = await server.fetch(`${server.origin}/api/agents/connections`, {
      headers: { 'x-test-user': 'alice' },
    });
    const { connections } = (await list.json()) as {
      connections: Array<{ grantId: string; clientName: string; blogIds: string[] }>;
    };
    expect(connections).toHaveLength(1);
    expect(connections[0]).toMatchObject({ clientName: 'Test Agent', blogIds: [blogId] });

    const agentDenied = await server.fetch(`${server.origin}/api/agents/connections`, {
      headers: { 'x-test-user': 'alice', 'x-test-agent': 'evil' },
    });
    expect(agentDenied.status).toBe(403);

    const revoked = await server.fetch(
      `${server.origin}/api/agents/connections/${connections[0]?.grantId}`,
      { method: 'DELETE', headers: { 'x-test-user': 'alice' } },
    );
    expect(revoked.status).toBe(204);
    const after = await server.fetch(`${server.origin}/api/agents/connections`, {
      headers: { 'x-test-user': 'alice' },
    });
    expect(((await after.json()) as { connections: unknown[] }).connections).toHaveLength(0);
  });

  it('resolves agent client IDs to their registered client_name', async () => {
    const { client, clientId } = await connectedAgent(['posts:read']);
    await client.close();
    const res = await server.fetch(
      `${server.origin}/api/agents/clients?id=${encodeURIComponent(clientId)}&id=unknown-client`,
      { headers: { 'x-test-user': 'alice' } },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      clients: { [clientId]: 'Test Agent', 'unknown-client': 'AI エージェント' },
    });
  });

  it('redirects a denied consent back to the client with access_denied', async () => {
    const clientId = await register();
    const { callback } = await authorize(clientId, {
      scopes: ['posts:read'],
      grant: [],
      blogIds: [blogId],
      deny: true,
    });
    expect(callback.searchParams.get('error')).toBe('access_denied');
  });
});

describe('rate limits over MCP', () => {
  it('limits write tool calls per connection per minute with a structured error', async () => {
    h.clock.current = new Date('2026-12-15T00:00:00Z');
    const { client } = await connectedAgent(['posts:read', 'drafts:write']);
    const draft = () =>
      client.callTool({
        name: 'create_draft',
        arguments: { blog_id: blogId, title: 'Burst', body_md: 'x' },
      });
    for (let i = 0; i < 10; i++) expect((await draft()).isError).toBeFalsy();
    const limited = await draft();
    expect(limited.isError).toBe(true);
    expect(parse(limited)).toMatchObject({
      error: 'rate_limited',
      retry_after: 60,
      details: { limit: 'burst_writes', scope: 'connection', max: 10, window_seconds: 60 },
    });
    // Read-only tools still work; a new minute frees the write bucket.
    expect((await client.callTool({ name: 'list_blogs', arguments: {} })).isError).toBeFalsy();
    h.clock.advanceMinutes(1);
    expect((await draft()).isError).toBeFalsy();
    await client.close();
  });

  it('answers other MCP requests over the limit with HTTP 429 and Retry-After', async () => {
    h.clock.current = new Date('2026-12-15T00:00:00Z');
    const { client, token } = await connectedAgent(['posts:read']);
    for (let i = 0; i < 60; i++) {
      await client.callTool({ name: 'list_blogs', arguments: {} });
    }
    const res = await server.fetch(`${server.origin}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token.access_token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await res.json()).toMatchObject({
      error: 'rate_limited',
      details: { limit: 'burst_calls', max: 60 },
    });
    await client.close().catch(() => undefined);
  });

  it('enforces the daily quota per user across connections and records it', async () => {
    h.clock.current = new Date();
    const admin = h.addUser('admin', 'admin');
    await h.services.settings.updateInstanceGeneral(admin, { agentDailyLimits: { drafts: 1 } });
    const first = await connectedAgent(['posts:read', 'drafts:write']);
    const second = await connectedAgent(['posts:read', 'drafts:write']);
    const args = { blog_id: blogId, title: 'Daily', body_md: 'x' };
    expect(
      (await first.client.callTool({ name: 'create_draft', arguments: args })).isError,
    ).toBeFalsy();
    const limited = await second.client.callTool({ name: 'create_draft', arguments: args });
    const body = parse(limited) as { message: string; retry_after: number };
    expect(body).toMatchObject({
      error: 'rate_limited',
      details: { limit: 'daily', kind: 'drafts', scope: 'user', max: 1, used: 1 },
    });
    expect(body.retry_after).toBeGreaterThan(0);
    expect(body.message).toMatch(/Daily limit reached/);
    const audit = h.database.sqlite
      .prepare(`SELECT agent_client_id FROM audit_log WHERE action = 'agent.rate_limited'`)
      .all() as Array<{ agent_client_id: string }>;
    expect(audit.map((r) => r.agent_client_id)).toEqual([second.clientId]);

    // A human can still create drafts in the web UI.
    await h.services.posts.createDraft(sessionPrincipal('alice'), {
      blogId,
      title: 'Human',
      bodyMd: 'x',
    });
    const usage = await server.fetch(`${server.origin}/api/agents/usage`, {
      headers: { 'x-test-user': 'alice' },
    });
    expect(await usage.json()).toMatchObject({
      used: { drafts: 1 },
      byClient: { [first.clientId]: { drafts: 1 } },
    });
    await first.client.close();
    await second.client.close();
  });
});
