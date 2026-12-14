import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Page } from 'playwright';
import type { ApiClient } from './api.ts';

export const REDIRECT_URI = 'http://127.0.0.1:53682/callback';

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString('base64url');

export interface PendingAuthorization {
  clientId: string;
  verifier: string;
  resource: string;
  /** Open this in a logged-in browser: it redirects to the consent screen. */
  authorizeUrl: string;
}

/** Dynamic client registration + PKCE, the way an MCP client (e.g. Claude Code) starts the OAuth flow. */
export async function beginAuthorization(
  origin: string,
  clientName: string,
  scope = 'posts:read drafts:write assets:write review:request',
): Promise<PendingAuthorization> {
  const meta = (await (
    await fetch(new URL('/.well-known/oauth-protected-resource/mcp', origin))
  ).json()) as {
    resource: string;
  };
  const reg = await fetch(new URL('/oauth/register', origin), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: 'none',
    }),
  });
  if (reg.status !== 201) throw new Error(`DCR failed: ${reg.status} ${await reg.text()}`);
  const { client_id: clientId } = (await reg.json()) as { client_id: string };
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
  );
  const url = new URL('/oauth/authorize', origin);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope,
    state: 'videos',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: meta.resource,
  }).toString();
  return { clientId, verifier, resource: meta.resource, authorizeUrl: url.toString() };
}

const CONNECTED_HTML =
  '<html><body style="font-family:sans-serif;padding:4rem;background:#efeeeb;color:#2b2d31"><h1>接続しました</h1><p>このタブを閉じて、エージェントに戻ってください。</p></body></html>';

/**
 * Resolves with the authorization code from the consent POST's redirect to REDIRECT_URI (nothing
 * listens there; the page's CSP form-action may also block following it). Shows a "connected" page.
 */
export async function captureCode(page: Page): Promise<() => Promise<string>> {
  let resolve!: (code: string) => void;
  const done = new Promise<string>((r) => (resolve = r));
  const onResponse = (response: import('playwright').Response) => {
    const location = response.headers()['location'];
    if (!location?.startsWith(REDIRECT_URI)) return;
    const code = new URL(location).searchParams.get('code');
    if (!code) return;
    resolve(code);
    page.off('response', onResponse);
    void page.setContent(CONNECTED_HTML).catch(() => undefined);
  };
  page.on('response', onResponse);
  await page.route(
    (url) => url.href.startsWith(REDIRECT_URI),
    (route) =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: CONNECTED_HTML }),
  );
  return () =>
    Promise.race([
      done,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`no redirect to ${REDIRECT_URI} (page: ${page.url()})`)),
          20_000,
        ),
      ),
    ]);
}

export async function exchangeCode(
  origin: string,
  pending: PendingAuthorization,
  code: string,
): Promise<string> {
  const res = await fetch(new URL('/oauth/token', origin), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: pending.clientId,
      code_verifier: pending.verifier,
      resource: pending.resource,
    }),
  });
  if (!res.ok) throw new Error(`token exchange failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

/** Same flow without a browser: approves the consent screen over HTTP with the user's session. */
export async function authorizeHeadless(
  api: ApiClient,
  clientName: string,
  blogId: string,
): Promise<string> {
  const pending = await beginAuthorization(api.origin, clientName);
  const toConsent = await api.raw(pending.authorizeUrl.replace(api.origin, ''));
  const consentUrl = new URL(toConsent.headers.get('location') ?? '', api.origin);
  const handle = consentUrl.searchParams.get('handle') ?? '';
  const consent = await api.get<{ defaultScopes: string[] }>(`/api/agents/consent/${handle}`);
  const form = new URLSearchParams({ handle, decision: 'approve', blog_id: blogId });
  for (const s of consent.defaultScopes) form.append('scope', s);
  const approved = await api.raw('/oauth/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  const code = new URL(approved.headers.get('location') ?? '').searchParams.get('code');
  if (!code) throw new Error('consent did not return a code');
  return exchangeCode(api.origin, pending, code);
}

export async function connectMcp(
  origin: string,
  token: string,
  name = 'Claude Code (demo)',
): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      authProvider: { token: async () => token },
    }),
  );
  return client;
}

/** Calls a tool and parses its JSON text result. */
export async function callTool<T>(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: Array<{ type: string; text?: string }>;
  };
  const text = result.content.find((c) => c.type === 'text')?.text ?? 'null';
  if (result.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text) as T;
}
