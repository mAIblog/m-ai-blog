import {
  rateLimitedEmail,
  sessionPrincipal,
  type EmailPort,
  type OutgoingEmail,
} from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { betterAuthAccountAuth } from './account-auth.ts';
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

/**
 * Signs up with email + password. With email delivery on, sign-up does not sign in and an
 * unverified account cannot sign in, so by default the address is marked verified and the
 * jar then signs in; `{ verified: false }` leaves the account unverified and the jar empty.
 */
async function signUpWithEmail(
  email = 'ann@example.test',
  password = 'correct-horse-1',
  { verified = true } = {},
) {
  const jar = new Jar();
  const res = await call('/api/auth/sign-up/email', {
    body: { email, password, name: 'Ann', callbackURL: '/account' },
    jar,
  });
  expect(res.status).toBe(200);
  if (!verified) return jar;
  h.database.sqlite.prepare('UPDATE users SET email_verified = 1 WHERE email = ?').run(email);
  const signIn = await call('/api/auth/sign-in/email', { body: { email, password }, jar });
  expect(signIn.status).toBe(200);
  return jar;
}

describe('emails', () => {
  beforeEach(async () => {
    setup();
    await bootstrap();
    await setMode('open');
  });

  it('sends a verification email at sign-up; the link verifies the address', async () => {
    await signUpWithEmail('ann@example.test', 'correct-horse-1', { verified: false });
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
    await signUpWithEmail('ann@example.test', 'correct-horse-1', { verified: false });
    expect(inner.sent).toHaveLength(1); // verification at sign-up

    const reset = await call('/api/auth/request-password-reset', {
      body: { email: 'ann@example.test', redirectTo: '/reset-password' },
    });
    expect(reset.status).toBe(200); // same answer, mail dropped
    expect(inner.sent).toHaveLength(1);

    const resend = await call('/api/auth/send-verification-email', {
      body: { email: 'ann@example.test', callbackURL: '/account' },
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
    h.database.sqlite.prepare('UPDATE users SET email_verified = 1').run();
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
    h.database.sqlite.prepare('UPDATE users SET email_verified = 1').run();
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
    h.database.sqlite.prepare('UPDATE users SET email_verified = 1').run();
    const location = await githubSignIn(jar, '/api/auth/link-social');
    expect(location).toContain('account_already_linked_to_different_user');
    expect(githubAccounts()).toEqual([{ user_id: owner?.id }]);
  });

  it('GitHub sign-in with the same address links only to a verified local account', async () => {
    await signUpWithEmail('ann@example.test', 'correct-horse-1', { verified: false });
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

describe('account pre-hijacking', () => {
  beforeEach(async () => {
    setup();
    await bootstrap();
    await setMode('open');
  });

  const count = (sql: string, ...params: string[]) =>
    (h.database.sqlite.prepare(sql).get(...params) as { n: number }).n;

  it('an unverified account cannot add a passkey or link GitHub', async () => {
    // Only an instance admin can be signed in unverified (see the sign-in tests).
    await signUpWithEmail('ann@example.test', 'correct-horse-1', { verified: false });
    h.database.sqlite
      .prepare("UPDATE users SET role = 'admin' WHERE email = 'ann@example.test'")
      .run();
    const jar = new Jar();
    const signIn = await call('/api/auth/sign-in/email', {
      body: { email: 'ann@example.test', password: 'correct-horse-1' },
      jar,
    });
    expect(signIn.status).toBe(200);
    const options = await call('/api/auth/passkey/generate-register-options', { jar });
    expect(options.status).toBe(403);
    expect(((await options.json()) as { code?: string }).code).toBe(
      'EMAIL_NOT_VERIFIED_FOR_LOGIN_METHOD',
    );
    const verify = await call('/api/auth/passkey/verify-registration', {
      body: { response: {} },
      jar,
    });
    expect(verify.status).toBe(403);
    const link = await call('/api/auth/link-social', {
      body: { provider: 'github', callbackURL: '/account' },
      jar,
    });
    expect(link.status).toBe(403);
  });

  it('is allowed when the instance does not send email (nobody could verify)', async () => {
    setup({}, { mailer: { delivers: false, send: async () => undefined } });
    await bootstrap();
    await setMode('open');
    const jar = new Jar();
    const res = await call('/api/auth/sign-up/email', {
      body: { email: 'ann@example.test', password: 'correct-horse-1', name: 'Ann' },
      jar,
    });
    expect(res.status).toBe(200); // signed in right away: there is no way to verify
    expect(userRow('ann@example.test')?.email_verified).toBe(0);
    expect((await call('/api/auth/passkey/generate-register-options', { jar })).status).toBe(200);
  });

  /**
   * A squatter's unverified account with a passkey, a GitHub link and a session (planted
   * directly: through the API an unverified account can no longer get any of them).
   */
  async function squat() {
    await signUpWithEmail('victim@example.test', 'squatter-pass-1', { verified: false });
    const id = userRow('victim@example.test')?.id ?? '';
    h.database.sqlite
      .prepare(
        `INSERT INTO passkeys (id, name, public_key, user_id, credential_id, counter, device_type, backed_up)
         VALUES ('pk-squat', 'k', 'pk', ?, 'cred-squat', 0, 'singleDevice', 0)`,
      )
      .run(id);
    h.database.sqlite
      .prepare(
        "INSERT INTO accounts (id, account_id, provider_id, user_id) VALUES ('acc-squat', '999', 'github', ?)",
      )
      .run(id);
    h.database.sqlite
      .prepare(
        "INSERT INTO sessions (id, expires_at, token, user_id) VALUES ('s-squat', ?, 'tok-squat', ?)",
      )
      .run(Date.now() + 86_400_000, id);
    return { id };
  }

  const expectPurged = (id: string) => {
    expect(count('SELECT count(*) AS n FROM passkeys WHERE user_id = ?', id)).toBe(0);
    expect(
      count(
        "SELECT count(*) AS n FROM accounts WHERE user_id = ? AND provider_id <> 'credential'",
        id,
      ),
    ).toBe(0);
    expect(count('SELECT count(*) AS n FROM sessions WHERE user_id = ?', id)).toBe(0);
  };

  it('verifying the address removes passkeys, OAuth links and old sessions, and signs nobody in', async () => {
    const { id } = await squat();
    const link = /https?:\/\/\S+verify-email\?token=\S+/.exec(mailer.sent.at(-1)?.text ?? '')?.[0];
    expect(link).toBeTruthy();
    const url = new URL(link as string);
    const res = await call(url.pathname + url.search); // the real owner, from their mailbox
    expectPurged(id);
    expect(userRow('victim@example.test')?.email_verified).toBe(1);
    // No session for whoever opened the link: they go to the login page.
    expect(res.headers.getSetCookie().some((c) => /session_token=[^;]/.test(c))).toBe(false);
    expect(count('SELECT count(*) AS n FROM sessions WHERE user_id = ?', id)).toBe(0);
  });

  it('a password reset of an unverified account does the same and verifies the address', async () => {
    const { id } = await squat();
    mailer.sent.length = 0;
    await call('/api/auth/request-password-reset', {
      body: { email: 'victim@example.test', redirectTo: '/reset-password' },
    });
    const link = /https?:\/\/\S+\/reset-password\/\S+/.exec(mailer.sent[0]?.text ?? '')?.[0];
    const landing = await call(new URL(link as string).pathname + new URL(link as string).search);
    const token = new URL(landing.headers.get('location') ?? '', ORIGIN).searchParams.get('token');
    const reset = await call('/api/auth/reset-password', {
      body: { token, newPassword: 'owner-pass-2' },
    });
    expect(reset.status).toBe(200);
    expectPurged(id);
    expect(userRow('victim@example.test')?.email_verified).toBe(1);
    const signIn = (password: string) =>
      call('/api/auth/sign-in/email', { body: { email: 'victim@example.test', password } });
    expect((await signIn('squatter-pass-1')).status).toBe(401);
    expect((await signIn('owner-pass-2')).status).toBe(200);
  });

  it('a verified account keeps its passkeys and links on a password reset', async () => {
    await signUpWithEmail();
    const id = userRow('ann@example.test')?.id ?? '';
    h.database.sqlite.prepare('UPDATE users SET email_verified = 1').run();
    h.database.sqlite
      .prepare(
        `INSERT INTO passkeys (id, name, public_key, user_id, credential_id, counter, device_type, backed_up)
         VALUES ('pk-own', 'k', 'pk', ?, 'cred-own', 0, 'singleDevice', 0)`,
      )
      .run(id);
    mailer.sent.length = 0;
    await call('/api/auth/request-password-reset', {
      body: { email: 'ann@example.test', redirectTo: '/reset-password' },
    });
    const link = /https?:\/\/\S+\/reset-password\/\S+/.exec(mailer.sent[0]?.text ?? '')?.[0];
    const landing = await call(new URL(link as string).pathname + new URL(link as string).search);
    const token = new URL(landing.headers.get('location') ?? '', ORIGIN).searchParams.get('token');
    await call('/api/auth/reset-password', { body: { token, newPassword: 'ann-pass-2' } });
    expect(count('SELECT count(*) AS n FROM passkeys WHERE user_id = ?', id)).toBe(1);
  });
});

describe('password sign-in needs a verified address while email is sent', () => {
  beforeEach(async () => {
    setup();
    await bootstrap();
    await setMode('open');
  });

  const signIn = (email: string, password: string, jar = new Jar()) =>
    call('/api/auth/sign-in/email', { body: { email, password }, jar });

  it('sign-up does not sign in; signing in unverified is refused and resends the link', async () => {
    const jar = await signUpWithEmail('squat@example.test', 'squatter-pass-1', { verified: false });
    expect(jar.cookies.size).toBe(0);
    mailer.sent.length = 0;

    const refused = await signIn('squat@example.test', 'squatter-pass-1');
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code?: string }).code).toBe('EMAIL_NOT_VERIFIED');
    expect(refused.headers.getSetCookie().some((c) => /session_token=[^;]/.test(c))).toBe(false);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.to).toBe('squat@example.test');
    expect(mailer.sent[0]?.text).toContain(encodeURIComponent('/login?verified=1'));
    expect(mailer.sent[0]?.text).toContain('アカウントは有効になりません');

    // A wrong password says nothing about verification (and sends nothing).
    mailer.sent.length = 0;
    expect((await signIn('squat@example.test', 'wrong-password-1')).status).toBe(401);
    expect(mailer.sent).toHaveLength(0);
  });

  it('after verifying, the owner signs in normally with the sign-up password', async () => {
    await signUpWithEmail('ann@example.test', 'correct-horse-1', { verified: false });
    const link = /https?:\/\/\S+verify-email\?token=\S+/.exec(mailer.sent.at(-1)?.text ?? '')?.[0];
    const url = new URL(link as string);
    const res = await call(url.pathname + url.search);
    expect(res.headers.get('location')).toBe('/account'); // the sign-up's callbackURL, no session
    expect(res.headers.getSetCookie().some((c) => /session_token=[^;]/.test(c))).toBe(false);
    expect((await signIn('ann@example.test', 'correct-horse-1')).status).toBe(200);
  });

  it('instance admins are not locked out while unverified', async () => {
    await signUpWithEmail('admin@example.test', 'admin-pass-123', { verified: false });
    h.database.sqlite
      .prepare("UPDATE users SET role = 'admin' WHERE email = 'admin@example.test'")
      .run();
    expect((await signIn('admin@example.test', 'admin-pass-123')).status).toBe(200);
  });
});

describe('display names', () => {
  beforeEach(async () => {
    setup();
    await bootstrap();
    await setMode('open');
  });

  const signUp = (name: string) =>
    call('/api/auth/sign-up/email', {
      body: { email: 'n@example.test', password: 'name-test-pass', name },
    });

  it('refuses long names, line breaks and links at sign-up', async () => {
    for (const [name, code] of [
      ['x'.repeat(51), 'DISPLAY_NAME_TOO_LONG'],
      ['Ann\nClick here', 'DISPLAY_NAME_LINE_BREAK'],
      ['Visit https://evil.example', 'DISPLAY_NAME_URL'],
      ['evil.com support', 'DISPLAY_NAME_URL'],
      ['   ', 'DISPLAY_NAME_EMPTY'],
    ] as const) {
      const res = await signUp(name);
      expect(res.status, name).toBe(400);
      expect(((await res.json()) as { code?: string }).code).toBe(code);
    }
    expect(userRow('n@example.test')).toBeUndefined();
    expect((await signUp('Mr.Smith 山田 太郎')).status).toBe(200);
  });

  it('also on profile updates', async () => {
    const jar = await signUpWithEmail();
    const res = await call('/api/auth/update-user', { body: { name: 'see www.evil.test' }, jar });
    expect(res.status).toBe(400);
  });

  it('cleans names that come from GitHub instead of refusing the sign-up', async () => {
    githubEmail = 'gh-name@example.test';
    const realFetch2 = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === 'api.github.com' && url.pathname === '/user') {
        return Response.json({
          id: 777,
          login: 'gh',
          name: `Octo\nhttps://evil.example ${'y'.repeat(80)}`,
          email: githubEmail,
        });
      }
      return realFetch2(input, init);
    }) as typeof fetch;
    expect(await githubSignIn(new Jar())).toBe('/dashboard');
    const row = h.database.sqlite
      .prepare('SELECT name FROM users WHERE email = ?')
      .get('gh-name@example.test') as { name: string };
    expect(row.name).not.toMatch(/https|\n/);
    expect(Array.from(row.name).length).toBeLessThanOrEqual(50);
    expect(row.name.startsWith('Octo')).toBe(true);
  });
});

describe('re-authentication before account deletion (betterAuthAccountAuth)', () => {
  it("checks the signed-in user's password and expires the session cookies", async () => {
    setup();
    await bootstrap();
    await setMode('open');
    const jar = await signUpWithEmail();
    const accountAuth = betterAuthAccountAuth(auth);
    const headers = new Headers({ origin: ORIGIN, cookie: jar.header() });
    expect(await accountAuth.verifyPassword(headers, 'correct-horse-1')).toBe(true);
    expect(await accountAuth.verifyPassword(headers, 'wrong-horse-1')).toBe(false);
    // No session, no answer.
    expect(
      await accountAuth.verifyPassword(new Headers({ origin: ORIGIN }), 'correct-horse-1'),
    ).toBe(false);
    const cookies = await accountAuth.expiredSessionCookies();
    expect(cookies.some((c) => c.startsWith('better-auth.session_token=;'))).toBe(true);
    expect(cookies.every((c) => c.includes('Max-Age=0'))).toBe(true);
  });

  it('has no password to check for a GitHub-only account', async () => {
    setup();
    await bootstrap();
    await setMode('open');
    const jar = new Jar();
    expect(await githubSignIn(jar)).toBe('/dashboard');
    const headers = new Headers({ origin: ORIGIN, cookie: jar.header() });
    expect(await betterAuthAccountAuth(auth).verifyPassword(headers, 'anything-at-all')).toBe(
      false,
    );
  });
});
