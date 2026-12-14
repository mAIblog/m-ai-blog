// Smoke test against a running local worker (wrangler dev), using a real MCP client.
// Usage: node packages/server/scripts/mcp-smoke.ts [origin]   (default http://localhost:3000)
// Signs up a throwaway user, creates a blog, registers an OAuth client (DCR), approves the
// consent screen, exchanges the code with PKCE, then calls MCP tools over Streamable HTTP.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const origin = process.argv[2] ?? 'http://localhost:3000';
const redirectUri = 'http://127.0.0.1:53682/callback';
const jar = new Map<string, string>();

const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
const remember = (res: Response) => {
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';');
    const i = pair?.indexOf('=') ?? -1;
    if (pair && i > 0) jar.set(pair.slice(0, i), pair.slice(i + 1));
  }
};
async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (jar.size > 0) headers.set('cookie', cookieHeader());
  headers.set('origin', origin);
  const res = await fetch(new URL(path, origin), { ...init, headers, redirect: 'manual' });
  remember(res);
  return res;
}
const expectStatus = async (res: Response, status: number, what: string) => {
  if (res.status !== status) {
    throw new Error(`${what}: expected ${status}, got ${res.status}: ${await res.text()}`);
  }
  return res;
};
const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString('base64url');
const step = (msg: string) => console.log(`- ${msg}`);

const suffix = Math.random().toString(36).slice(2, 8);
const email = `smoke-${suffix}@example.com`;
await expectStatus(
  await call('/api/auth/sign-up/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'smoke-password-123', name: `Smoke ${suffix}` }),
  }),
  200,
  'sign up',
);
step(`signed up ${email}`);

const blog = (await (
  await expectStatus(
    await call('/api/blogs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ handle: `smoke${suffix}`, displayName: 'Smoke', title: 'Smoke blog' }),
    }),
    201,
    'create blog',
  )
).json()) as { blog: { id: string } };
step(`created blog ${blog.blog.id}`);

const meta = (await (await call('/.well-known/oauth-protected-resource/mcp')).json()) as {
  resource: string;
  authorization_servers: string[];
};
step(`resource metadata: ${meta.resource}`);

const registered = (await (
  await expectStatus(
    await call('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'mcp-smoke',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
      }),
    }),
    201,
    'DCR',
  )
).json()) as { client_id: string };
step(`registered client ${registered.client_id}`);

const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
const authorize = new URL('/oauth/authorize', origin);
authorize.search = new URLSearchParams({
  response_type: 'code',
  client_id: registered.client_id,
  redirect_uri: redirectUri,
  scope: 'posts:read drafts:write review:request',
  state: 'smoke',
  code_challenge: challenge,
  code_challenge_method: 'S256',
  resource: meta.resource,
}).toString();
const toConsent = await expectStatus(
  await call(authorize.pathname + authorize.search),
  302,
  'authorize',
);
const consentUrl = new URL(toConsent.headers.get('location') ?? '', origin);
const handle = consentUrl.searchParams.get('handle') ?? '';
await expectStatus(await call(consentUrl.pathname + consentUrl.search), 200, 'consent page');
const consent = (await (await call(`/api/agents/consent/${handle}`)).json()) as {
  client: { name: string };
  defaultScopes: string[];
};
step(
  `consent page for "${consent.client.name}", default scopes ${consent.defaultScopes.join(' ')}`,
);

const form = new URLSearchParams({ handle, decision: 'approve', blog_id: blog.blog.id });
for (const s of consent.defaultScopes) form.append('scope', s);
const approved = await expectStatus(
  await call('/oauth/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form,
  }),
  302,
  'approve',
);
const callback = new URL(approved.headers.get('location') ?? '');
const code = callback.searchParams.get('code');
if (!code) throw new Error(`no code in ${callback}`);
step('approved consent, got authorization code');

const token = (await (
  await expectStatus(
    await call('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: registered.client_id,
        code_verifier: verifier,
        resource: meta.resource,
      }),
    }),
    200,
    'token',
  )
).json()) as { access_token: string; scope: string };
step(`token issued, scope: ${token.scope}`);

const client = new Client({ name: 'mcp-smoke', version: '1.0.0' });
await client.connect(
  new StreamableHTTPClientTransport(new URL('/mcp', origin), {
    authProvider: { token: async () => token.access_token },
  }),
);
const tools = await client.listTools();
step(`tools/list: ${tools.tools.map((t) => t.name).join(', ')}`);

const text = (r: unknown) =>
  JSON.parse((r as { content: Array<{ text: string }> }).content[0]?.text ?? 'null') as Record<
    string,
    unknown
  >;
const created = text(
  await client.callTool({
    name: 'create_draft',
    arguments: {
      blog_id: blog.blog.id,
      title: 'Smoke post',
      body_md: '# Smoke\n\nWritten over MCP.',
    },
  }),
) as { post: { id: string; head_revision_id: string; status: string } };
step(`create_draft: post ${created.post.id} (${created.post.status})`);

const preview = text(
  await client.callTool({
    name: 'render_preview',
    arguments: { revision_id: created.post.head_revision_id },
  }),
) as { preview_url?: string; warnings?: unknown[] };
step(
  `render_preview: ${preview.preview_url ?? '(no url)'}, warnings ${preview.warnings?.length ?? 0}`,
);
if (preview.preview_url) {
  const page = await fetch(preview.preview_url);
  step(`GET preview url without login: ${page.status}`);
}

const reviewed = text(
  await client.callTool({
    name: 'request_review',
    arguments: { revision_id: created.post.head_revision_id, change_note: 'smoke test' },
  }),
) as { post: { status: string } };
step(`request_review: status ${reviewed.post.status}`);

const denied = await client.callTool({
  name: 'publish',
  arguments: { revision_id: created.post.head_revision_id },
});
step(
  `publish without posts:publish: isError=${String(denied.isError)} ${JSON.stringify(text(denied))}`,
);

await client.close();
console.log('smoke OK');
