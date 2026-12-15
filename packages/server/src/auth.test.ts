import {
  rateLimitedEmail,
  sessionPrincipal,
  type EmailPort,
  type OutgoingEmail,
} from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createAuth, type AuthDeps } from './auth.ts';
import type { ServerEnv } from './env.ts';
import { createHarness, MemoryKV, type Harness } from './testing.ts';

const ORIGIN = 'http://localhost:3000';

const ENV = {
  BETTER_AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
  BETTER_AUTH_URL: ORIGIN,
  GITHUB_CLIENT_ID: 'gh-client',
  GITHUB_CLIENT_SECRET: 'gh-secret',
} as ServerEnv;

class CapturingMailer implements EmailPort {
  readonly delivers = true;
  readonly sent: OutgoingEmail[] = [];
  async send(message: OutgoingEmail) {
    this.sent.push(message);
  }
}

/** Cookie jar over Set-Cookie headers (name=value only). */
class Jar {
  readonly cookies = new Map<string, string>();
  take(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const index = pair?.indexOf('=') ?? -1;
      if (!pair || index < 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1);
      if (value === '' || /max-age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

let h: Harness;
let mailer: CapturingMailer;
let auth: ReturnType<typeof createAuth>;
const realFetch = globalThis.fetch;
let githubEmail = 'octo@example.test';
let githubId = 4242;
let githubVerified = true;

const setup = (config: Parameters<typeof createHarness>[0] = {}, deps: AuthDeps = {}) => {
  h = createHarness(config);
  mailer = new CapturingMailer();
  auth = createAuth(ENV, {
    db: h.database.db as AuthDeps['db'],
    services: () => h.services,
    mailer,
    ...deps,
  });
};

/** Request against the auth handler; JSON bodies, same-origin, cookies from the jar. */
const call = async (path: string, init: { method?: string; body?: unknown; jar?: Jar } = {}) => {
  const headers = new Headers({ origin: ORIGIN });
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  const cookie = init.jar?.header();
  if (cookie) headers.set('cookie', cookie);
  const response = await auth.handler(
    new Request(new URL(path, ORIGIN), {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers,
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
    }),
  );
  init.jar?.take(response);
  return response;
};

/** Runs the whole GitHub OAuth round trip (GitHub itself stubbed); returns the final redirect. */
async function githubSignIn(jar: Jar, path = '/api/auth/sign-in/social'): Promise<string> {
  const start = await call(path, {
    body: { provider: 'github', callbackURL: '/dashboard', errorCallbackURL: '/login' },
    jar,
  });
  expect(start.status).toBe(200);
  const { url } = (await start.json()) as { url: string };
  const state = new URL(url).searchParams.get('state');
  expect(state).toBeTruthy();
  const callback = await call(`/api/auth/callback/github?code=gh-code&state=${state}`, { jar });
  expect([302, 303]).toContain(callback.status);
  return callback.headers.get('location') ?? '';
}

const userRow = (email: string) =>
  h.database.sqlite
    .prepare('SELECT id, role, status, email_verified, invite_id FROM users WHERE email = ?')
    .get(email) as
    | { id: string; role: string; status: string; email_verified: number; invite_id: string | null }
    | undefined;

beforeEach(() => {
  githubEmail = 'octo@example.test';
  githubId = 4242;
  githubVerified = true;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host === 'github.com' && url.pathname === '/login/oauth/access_token') {
      return Response.json({ access_token: 'gh-token', token_type: 'bearer', scope: 'user:email' });
    }
    if (url.host === 'api.github.com' && url.pathname === '/user') {
      return Response.json({
        id: githubId,
        login: 'octo',
        name: 'Octo Cat',
        email: githubEmail,
        avatar_url: 'https://avatars.example.test/octo.png',
      });
    }
    if (url.host === 'api.github.com' && url.pathname === '/user/emails') {
      return Response.json([{ email: githubEmail, primary: true, verified: githubVerified }]);
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  h?.database.close();
});

const bootstrap = async () => {
  expect(await h.services.context.repo.claimBootstrap()).toBe(true);
  h.addUser('root', 'admin');
};
const setMode = (mode: 'invite' | 'approval' | 'open') =>
  h.services.context.repo.updateInstanceSettings({ registrationMode: mode });

describe('GitHub sign-up goes through the registration rules (databaseHooks)', () => {
  it('invite mode: refused without an invite, admitted with one (and the invite is used)', async () => {
    setup();
    await bootstrap();
    await setMode('invite');
    const refused = await githubSignIn(new Jar());
    expect(refused).toContain('error=');
    expect(userRow(githubEmail)).toBeUndefined();

    const { token, invite } = await h.services.admin.createInvite(sessionPrincipal('root'), {});
    const jar = new Jar();
    jar.cookies.set('mab_invite', token);
    const admitted = await githubSignIn(jar);
    expect(admitted).toBe('/dashboard');
    expect(userRow(githubEmail)).toMatchObject({
      role: 'member',
      status: 'active',
      email_verified: 1,
      invite_id: invite.id,
    });
    expect((await h.services.context.repo.getInstanceInvite(invite.id))?.usedCount).toBe(1);
  });

  it('approval mode: the GitHub account waits for approval', async () => {
    setup();
    await bootstrap();
    await setMode('approval');
    expect(await githubSignIn(new Jar())).toBe('/dashboard');
    expect(userRow(githubEmail)).toMatchObject({ role: 'member', status: 'pending' });
  });

  it('open mode: active member', async () => {
    setup();
    await bootstrap();
    await setMode('open');
    expect(await githubSignIn(new Jar())).toBe('/dashboard');
    expect(userRow(githubEmail)).toMatchObject({ role: 'member', status: 'active' });
  });

  it('BOOTSTRAP_TOKEN: the first GitHub account needs the token and then becomes admin', async () => {
    setup({ bootstrapToken: 'boot-secret', requireBootstrapToken: true });
    await setMode('open');
    expect(await githubSignIn(new Jar())).toContain('error=');
    expect(userRow(githubEmail)).toBeUndefined();

    const wrong = new Jar();
    wrong.cookies.set('mab_bootstrap', 'nope');
    expect(await githubSignIn(wrong)).toContain('error=');

    const jar = new Jar();
    jar.cookies.set('mab_bootstrap', 'boot-secret');
    expect(await githubSignIn(jar)).toBe('/dashboard');
    expect(userRow(githubEmail)).toMatchObject({ role: 'admin', status: 'active' });
  });

  it('a public deployment without BOOTSTRAP_TOKEN refuses GitHub sign-ups', async () => {
    setup({ requireBootstrapToken: true });
    await setMode('open');
    expect(await githubSignIn(new Jar())).toContain('error=');
    expect(userRow(githubEmail)).toBeUndefined();
  });
});

async function signUpWithEmail(email = 'ann@example.test', password = 'correct-horse-1') {
  const jar = new Jar();
  const res = await call('/api/auth/sign-up/email', {
    body: { email, password, name: 'Ann', callbackURL: '/account' },
    jar,
  });
  expect(res.status).toBe(200);
  return jar;
}

describe('emails', () => {
  beforeEach(async () => {
    setup();
    await bootstrap();
    await setMode('open');
  });

  it('sends a verification email at sign-up; the link verifies the address', async () => {
    await signUpWithEmail();
    expect(mailer.sent).toHaveLength(1);
    const [mail] = mailer.sent;
    expect(mail?.to).toBe('ann@example.test');
    expect(mail?.subject).toContain('メールアドレスの確認');
    expect(mail?.html).toContain('mAIblog');
    const link = /https?:\/\/\S+verify-email\?token=\S+/.exec(mail?.text ?? '')?.[0];
    expect(link).toBeTruthy();
    expect(userRow('ann@example.test')?.email_verified).toBe(0);
    const res = await call(new URL(link as string).pathname + new URL(link as string).search);
    expect([200, 302]).toContain(res.status);
    expect(userRow('ann@example.test')?.email_verified).toBe(1);
  });

  it('password reset: the emailed link leads to /reset-password and sets a new password', async () => {
    await signUpWithEmail();
    mailer.sent.length = 0;
    const res = await call('/api/auth/request-password-reset', {
      body: { email: 'ann@example.test', redirectTo: '/reset-password' },
    });
    expect(res.status).toBe(200);
    expect(mailer.sent).toHaveLength(1);
    const link = /https?:\/\/\S+\/reset-password\/\S+/.exec(mailer.sent[0]?.text ?? '')?.[0];
    expect(link).toBeTruthy();
    const url = new URL(link as string);
    const landing = await call(url.pathname + url.search);
    expect(landing.status).toBe(302);
    const target = new URL(landing.headers.get('location') ?? '', ORIGIN);
    expect(target.pathname).toBe('/reset-password');
    const token = target.searchParams.get('token');
    expect(token).toBeTruthy();

    const reset = await call('/api/auth/reset-password', {
      body: { token, newPassword: 'new-password-2' },
    });
    expect(reset.status).toBe(200);
    const signIn = await call('/api/auth/sign-in/email', {
      body: { email: 'ann@example.test', password: 'new-password-2' },
    });
    expect(signIn.status).toBe(200);
  });

  it('password reset for an unknown address answers the same and sends nothing', async () => {
    const res = await call('/api/auth/request-password-reset', {
      body: { email: 'nobody@example.test', redirectTo: '/reset-password' },
    });
    expect(res.status).toBe(200);
    expect(mailer.sent).toHaveLength(0);
  });

  it('email change of a verified account asks the current address first', async () => {
    const jar = await signUpWithEmail();
    h.database.sqlite.prepare('UPDATE users SET email_verified = 1').run();
    mailer.sent.length = 0;
    const res = await call('/api/auth/change-email', {
      body: { newEmail: 'ann2@example.test', callbackURL: '/account' },
      jar,
    });
    expect(res.status).toBe(200);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.to).toBe('ann@example.test');
    expect(mailer.sent[0]?.text).toContain('ann2@example.test');
  });
});

describe('email rate limit inside auth', () => {
  it('drops the second reset mail within a minute, and answers 429 to an explicit resend', async () => {
    const inner = new CapturingMailer();
    const kv = new MemoryKV();
    setup({}, {});
    await bootstrap();
    await setMode('open');
    auth = createAuth(ENV, {
      db: h.database.db as AuthDeps['db'],
      services: () => h.services,
      mailer: rateLimitedEmail(inner, kv, h.clock),
    });
    const jar = await signUpWithEmail();
    expect(inner.sent).toHaveLength(1); // verification at sign-up

    const reset = await call('/api/auth/request-password-reset', {
      body: { email: 'ann@example.test', redirectTo: '/reset-password' },
    });
    expect(reset.status).toBe(200); // same answer, mail dropped
    expect(inner.sent).toHaveLength(1);

    const resend = await call('/api/auth/send-verification-email', {
      body: { email: 'ann@example.test', callbackURL: '/account' },
      jar,
    });
    expect(resend.status).toBe(429);
  });
});

describe('account linking and passkeys', () => {
  beforeEach(async () => {
    setup();
    await bootstrap();
    await setMode('open');
  });

  it('links a GitHub account (with another address) to a signed-in account and unlinks it', async () => {
    const jar = await signUpWithEmail();
    githubEmail = 'other-address@example.test';
    const location = await githubSignIn(jar, '/api/auth/link-social');
    expect(location).toBe('/dashboard');
    const ann = userRow('ann@example.test');
    const linked = h.database.sqlite
      .prepare("SELECT user_id FROM accounts WHERE provider_id = 'github'")
      .all() as { user_id: string }[];
    expect(linked).toEqual([{ user_id: ann?.id }]);
    // No second user was created for the GitHub address.
    expect(userRow('other-address@example.test')).toBeUndefined();

    const list = await call('/api/auth/list-accounts', { jar });
    const accounts = (await list.json()) as { id: string; providerId: string; accountId: string }[];
    expect(accounts.map((a) => a.providerId).toSorted()).toEqual(['credential', 'github']);
    const github = accounts.find((a) => a.providerId === 'github');
    expect(github?.accountId).toBe(String(githubId));

    // unlink-account takes the Better Auth row id (not the provider's account id).
    const unlink = await call('/api/auth/unlink-account', {
      body: { accountId: github?.id },
      jar,
    });
    expect(unlink.status, await unlink.clone().text()).toBe(200);
    expect(
      h.database.sqlite
        .prepare("SELECT count(*) AS n FROM accounts WHERE provider_id = 'github'")
        .get(),
    ).toEqual({ n: 0 });
  });

  it('passkey registration options use BETTER_AUTH_URL as the relying party', async () => {
    const jar = await signUpWithEmail();
    const res = await call('/api/auth/passkey/generate-register-options', { jar });
    expect(res.status).toBe(200);
    const options = (await res.json()) as { rp: { id: string; name: string } };
    expect(options.rp).toEqual({ id: 'localhost', name: 'mAIblog' });
  });

  it('passkey registration needs a session', async () => {
    const res = await call('/api/auth/passkey/generate-register-options');
    expect(res.status).toBe(401);
  });
});

describe('login methods', () => {
  beforeEach(async () => {
    setup();
    await bootstrap();
    await setMode('open');
  });

  const githubAccounts = () =>
    h.database.sqlite
      .prepare("SELECT user_id FROM accounts WHERE provider_id = 'github'")
      .all() as { user_id: string }[];

  it('cannot take over a GitHub identity that is linked to another user', async () => {
    expect(await githubSignIn(new Jar())).toBe('/dashboard');
    const owner = userRow(githubEmail);
    const jar = await signUpWithEmail('bob@example.test');
    const location = await githubSignIn(jar, '/api/auth/link-social');
    expect(location).toContain('account_already_linked_to_different_user');
    expect(githubAccounts()).toEqual([{ user_id: owner?.id }]);
  });

  it('GitHub sign-in with the same address links only to a verified local account', async () => {
    await signUpWithEmail('ann@example.test');
    githubEmail = 'ann@example.test';
    // Unverified local address: no implicit link, no second account.
    expect(await githubSignIn(new Jar())).toContain('error=');
    expect(githubAccounts()).toEqual([]);

    h.database.sqlite.prepare('UPDATE users SET email_verified = 1').run();
    // GitHub's own address unverified: still no link.
    githubVerified = false;
    expect(await githubSignIn(new Jar())).toContain('error=');
    expect(githubAccounts()).toEqual([]);

    githubVerified = true;
    expect(await githubSignIn(new Jar())).toBe('/dashboard');
    expect(githubAccounts()).toEqual([{ user_id: userRow('ann@example.test')?.id }]);
    const users = h.database.sqlite.prepare('SELECT count(*) AS n FROM users').get();
    expect(users).toEqual({ n: 2 }); // root + ann
  });

  it('a GitHub-only account sets a password through the emailed reset link', async () => {
    const jar = new Jar();
    expect(await githubSignIn(jar)).toBe('/dashboard');
    mailer.sent.length = 0;
    const res = await call('/api/auth/request-password-reset', {
      body: { email: githubEmail, redirectTo: '/reset-password' },
      jar,
    });
    expect(res.status).toBe(200);
    const link = /https?:\/\/\S+\/reset-password\/\S+/.exec(mailer.sent[0]?.text ?? '')?.[0];
    expect(link).toBeTruthy();
    const url = new URL(link as string);
    const landing = await call(url.pathname + url.search);
    const token = new URL(landing.headers.get('location') ?? '', ORIGIN).searchParams.get('token');
    expect(
      (await call('/api/auth/reset-password', { body: { token, newPassword: 'pw-for-octo-1' } }))
        .status,
    ).toBe(200);
    const signIn = await call('/api/auth/sign-in/email', {
      body: { email: githubEmail, password: 'pw-for-octo-1' },
    });
    expect(signIn.status).toBe(200);
    const providers = h.database.sqlite
      .prepare('SELECT provider_id FROM accounts WHERE user_id = ? ORDER BY provider_id')
      .all(userRow(githubEmail)?.id) as { provider_id: string }[];
    expect(providers.map((p) => p.provider_id)).toEqual(['credential', 'github']);
  });

  it('refuses to unlink the only account', async () => {
    const jar = new Jar();
    await githubSignIn(jar);
    const accounts = (await (await call('/api/auth/list-accounts', { jar })).json()) as {
      id: string;
    }[];
    const res = await call('/api/auth/unlink-account', {
      body: { accountId: accounts[0]?.id },
      jar,
    });
    expect(res.status).toBe(400);
    expect(githubAccounts()).toHaveLength(1);
  });

  const addPasskeyRow = (userId: string, id: string) =>
    h.database.sqlite
      .prepare(
        `INSERT INTO passkeys (id, name, public_key, user_id, credential_id, counter, device_type, backed_up)
         VALUES (?, 'key', 'pk', ?, ?, 0, 'singleDevice', 0)`,
      )
      .run(id, userId, `cred-${id}`);

  it('deletes a passkey while another way to sign in remains', async () => {
    const jar = await signUpWithEmail();
    addPasskeyRow(userRow('ann@example.test')?.id ?? '', 'pk-1');
    const res = await call('/api/auth/passkey/delete-passkey', { body: { id: 'pk-1' }, jar });
    expect(res.status).toBe(200);
  });

  it('refuses to delete the last passkey when nothing else is left', async () => {
    const jar = await signUpWithEmail();
    const id = userRow('ann@example.test')?.id ?? '';
    addPasskeyRow(id, 'pk-only');
    h.database.sqlite.prepare('DELETE FROM accounts WHERE user_id = ?').run(id);
    const res = await call('/api/auth/passkey/delete-passkey', { body: { id: 'pk-only' }, jar });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code?: string }).code).toBe('LAST_LOGIN_METHOD');
    expect(h.database.sqlite.prepare('SELECT count(*) AS n FROM passkeys').get()).toEqual({ n: 1 });
  });
});
