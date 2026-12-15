import {
  CONTACT_DAILY_LIMIT,
  CONTACT_DELIVERY_HEADER,
  CONTACT_SIGNATURE_HEADER,
  contactEmail,
  contactWebhookPayload,
  DomainError,
  normalizeContactInput,
  signWebhookBody,
  validateWebhookUrl,
  type ContactDeliverJob,
  type EmailPort,
  type JobMessage,
  type OutgoingEmail,
} from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { consoleEmail, contactMailerFor } from './email.ts';
import type { ServerEnv } from './env.ts';
import { handleQueue } from './queue.ts';
import { contactRateLimitKey } from './routes/contact.ts';
import { createHarness, createTestApp, type Harness } from './testing.ts';
import { TURNSTILE_VERIFY_URL, turnstileKeysOf, verifyTurnstile } from './turnstile.ts';

const TEST_SECRET = '1x0000000000000000000000000000000AA';
const json = (body: unknown) => JSON.stringify(body);

const toHex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

const hmacHex = async (secret: string, data: string) => {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
};

const siteverify = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('validateWebhookUrl', () => {
  it('accepts public https URLs', () => {
    expect(validateWebhookUrl('https://hooks.slack.com/services/T/B/x').host).toBe(
      'hooks.slack.com',
    );
    expect(validateWebhookUrl('https://93.184.216.34/hook').hostname).toBe('93.184.216.34');
    expect(validateWebhookUrl('https://[2606:4700::1111]/hook').hostname).toBe('[2606:4700::1111]');
  });

  it.each([
    'http://hooks.example.com/x',
    'ftp://hooks.example.com/x',
    'https://user:pass@hooks.example.com/x',
    'https://localhost/x',
    'https://LOCALHOST./x',
    'https://api.localhost/x',
    'https://printer.local/x',
    'https://intranet/x',
    'https://127.0.0.1/x',
    'https://127.1/x',
    'https://2130706433/x',
    'https://0x7f000001/x',
    'https://0.0.0.0/x',
    'https://10.1.2.3/x',
    'https://100.64.0.1/x',
    'https://169.254.169.254/latest/meta-data',
    'https://172.16.0.1/x',
    'https://192.168.1.1/x',
    'https://224.0.0.1/x',
    'https://255.255.255.255/x',
    'https://[::1]/x',
    'https://[::]/x',
    'https://[fe80::1]/x',
    'https://[fc00::1]/x',
    'https://[fd12:3456::1]/x',
    'https://[::ffff:127.0.0.1]/x',
    'https://[2001:db8::1]/x',
    'not a url',
    '',
  ])('refuses %s', (url) => {
    expect(() => validateWebhookUrl(url)).toThrow(DomainError);
  });
});

describe('webhook signature', () => {
  it('signs "<t>.<body>" with HMAC-SHA256 in the documented header format', async () => {
    const body = json({ hello: 'world' });
    const header = await signWebhookBody('whsec_test', 1_700_000_000, body);
    expect(header).toBe(`t=1700000000,v1=${await hmacHex('whsec_test', `1700000000.${body}`)}`);
    expect(await signWebhookBody('whsec_other', 1_700_000_000, body)).not.toBe(header);
  });
});

describe('contact messages', () => {
  const label = {
    form: { kind: 'instance' as const },
    siteName: 'Site',
    blogTitle: null,
    handle: null,
    pageUrl: 'https://blog.example/contact',
  };

  it('rejects an email field that smuggles headers', () => {
    const result = normalizeContactInput({
      name: 'Mallory',
      email: 'a@example.com\r\nBcc: victim@example.com',
      subject: 'hi',
      body: 'x',
    });
    // The line break becomes a space, which no address may contain.
    expect(result).toEqual({ ok: false, field: 'email' });
  });

  it('keeps line breaks and other controls out of the subject and Reply-To', () => {
    const normalized = normalizeContactInput({
      name: 'Eve\nBcc: x@example.com',
      email: 'eve@example.com',
      subject: 'Hello\r\nBcc: victim@example.com\u{2028}x',
      body: 'line 1\r\nline 2\u{0007}',
    });
    if (!normalized.ok) throw new Error('expected a valid message');
    expect(normalized.message.subject).toBe('Hello Bcc: victim@example.com x');
    expect(normalized.message.body).toBe('line 1\nline 2');
    const email = contactEmail(label, normalized.message, new Date('2026-12-16T00:00:00Z'));
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.replyTo).toBe('eve@example.com');
    expect(email.text).toContain('未確認のアドレスです');
    expect(email.html).not.toContain('<script');
  });

  it('escapes Discord Markdown so a message cannot dress up a link', () => {
    const payload = contactWebhookPayload(
      'discord',
      label,
      {
        name: '[公式](https://evil.example)',
        email: 'a_b@example.com',
        subject: '**緊急** <https://evil.example>',
        body: '[こちら](https://evil.example) ~~x~~ `code` ||s|| # h > q - l',
      },
      new Date('2026-12-16T00:00:00Z'),
      'id-1',
    ) as { content: string; allowed_mentions: unknown };
    expect(payload.content).not.toMatch(/(^|[^\\])\[[^\]]*\]\(/);
    expect(payload.content).toContain('\\[公式\\]\\(https://evil.example\\)');
    expect(payload.content).toContain('\\*\\*緊急\\*\\* \\<https://evil.example\\>');
    expect(payload.content).toContain('\\~\\~x\\~\\~ \\`code\\` \\|\\|s\\|\\| \\# h \\> q \\- l');
    expect(payload.content).toContain('a\\_b@example.com');
    expect(payload.allowed_mentions).toEqual({ parse: [] });
  });

  it('puts the message id in the generic payload', () => {
    const payload = contactWebhookPayload(
      'generic',
      label,
      { name: 'n', email: null, subject: 's', body: 'b' },
      new Date('2026-12-16T00:00:00Z'),
      'id-1',
    );
    expect(payload).toMatchObject({ id: 'id-1', type: 'contact.message' });
  });

  it('enforces the length limits on the server', () => {
    const base = { name: 'n', email: null, subject: 's', body: 'b' };
    expect(normalizeContactInput({ ...base, name: 'x'.repeat(101) })).toEqual({
      ok: false,
      field: 'name',
    });
    expect(normalizeContactInput({ ...base, subject: 'x'.repeat(201) })).toEqual({
      ok: false,
      field: 'subject',
    });
    expect(normalizeContactInput({ ...base, body: 'x'.repeat(5001) })).toEqual({
      ok: false,
      field: 'body',
    });
    expect(normalizeContactInput({ ...base, body: 'x'.repeat(5000) }).ok).toBe(true);
  });
});

describe('verifyTurnstile', () => {
  it('posts the secret, token, remote IP and an idempotency key', async () => {
    const fetchMock = vi.fn(async () => siteverify({ success: true, hostname: 'blog.example' }));
    const outcome = await verifyTurnstile({
      secret: 'real-secret',
      token: 'token',
      remoteip: '203.0.113.9',
      expectedHostname: 'blog.example',
      fetch: fetchMock as unknown as typeof fetch,
    });
    expect(outcome).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(TURNSTILE_VERIFY_URL);
    const sent = JSON.parse(init.body as string);
    expect(sent).toMatchObject({
      secret: 'real-secret',
      response: 'token',
      remoteip: '203.0.113.9',
    });
    expect(sent.idempotency_key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('fails on an unsuccessful answer and on a host name mismatch', async () => {
    const fail = vi.fn(async () =>
      siteverify({ success: false, 'error-codes': ['timeout-or-duplicate'] }),
    );
    expect(
      await verifyTurnstile({ secret: 's', token: 't', fetch: fail as unknown as typeof fetch }),
    ).toEqual({ ok: false, reason: 'timeout-or-duplicate' });
    const otherHost = vi.fn(async () => siteverify({ success: true, hostname: 'evil.example' }));
    expect(
      await verifyTurnstile({
        secret: 'real-secret',
        token: 't',
        expectedHostname: 'blog.example',
        fetch: otherHost as unknown as typeof fetch,
      }),
    ).toEqual({ ok: false, reason: 'hostname-mismatch' });
  });

  it('skips the host name check for the documented test secret', async () => {
    const ok = vi.fn(async () => siteverify({ success: true, hostname: 'example.com' }));
    expect(
      await verifyTurnstile({
        secret: TEST_SECRET,
        token: 'XXXX.DUMMY.TOKEN.XXXX',
        expectedHostname: 'blog.example',
        fetch: ok as unknown as typeof fetch,
      }),
    ).toEqual({ ok: true });
  });

  it('refuses tokens made for another action, or for none', async () => {
    const answer = (action?: string) =>
      vi.fn(async () => siteverify({ success: true, hostname: 'blog.example', action }));
    const check = (fetchMock: ReturnType<typeof answer>) =>
      verifyTurnstile({
        secret: 'real-secret',
        token: 't',
        expectedHostname: 'blog.example',
        expectedAction: 'contact',
        fetch: fetchMock as unknown as typeof fetch,
      });
    expect(await check(answer('contact'))).toEqual({ ok: true });
    expect(await check(answer('login'))).toEqual({ ok: false, reason: 'action-mismatch' });
    expect(await check(answer(''))).toEqual({ ok: false, reason: 'action-mismatch' });
    expect(await check(answer(undefined))).toEqual({ ok: false, reason: 'action-mismatch' });
  });

  it('treats the documented test keys as not configured on a public deployment', () => {
    const test = {
      TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
      TURNSTILE_SECRET_KEY: TEST_SECRET,
    };
    expect(turnstileKeysOf({ ...test, BETTER_AUTH_URL: 'http://localhost:8787' })).toEqual({
      siteKey: '1x00000000000000000000AA',
      secret: TEST_SECRET,
    });
    expect(turnstileKeysOf({ ...test, BETTER_AUTH_URL: 'https://blog.example' })).toBeNull();
    expect(turnstileKeysOf({ ...test })).toBeNull();
    expect(
      turnstileKeysOf({
        TURNSTILE_SITE_KEY: '3x00000000000000000000FF',
        TURNSTILE_SECRET_KEY: 'real-secret',
        BETTER_AUTH_URL: 'https://blog.example',
      }),
    ).toBeNull();
    expect(
      turnstileKeysOf({
        TURNSTILE_SITE_KEY: '0x4AAAAAAA-real',
        TURNSTILE_SECRET_KEY: 'real-secret',
        BETTER_AUTH_URL: 'https://blog.example',
      }),
    ).toEqual({ siteKey: '0x4AAAAAAA-real', secret: 'real-secret' });
    expect(
      turnstileKeysOf({ TURNSTILE_SITE_KEY: 'site', BETTER_AUTH_URL: 'http://localhost' }),
    ).toBeNull();
  });

  it('retries once after a server error with the same idempotency key', async () => {
    const keys: string[] = [];
    const flaky = vi.fn(async (_url: string, init: RequestInit) => {
      keys.push(JSON.parse(init.body as string).idempotency_key);
      return keys.length === 1
        ? new Response('busy', { status: 503 })
        : siteverify({ success: true });
    });
    expect(
      await verifyTurnstile({ secret: 's', token: 't', fetch: flaky as unknown as typeof fetch }),
    ).toEqual({ ok: true });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('fails closed when Siteverify is unreachable or the token is malformed', async () => {
    const down = vi.fn(async () => {
      throw new Error('network');
    });
    expect(
      await verifyTurnstile({ secret: 's', token: 't', fetch: down as unknown as typeof fetch }),
    ).toEqual({ ok: false, reason: 'siteverify-unavailable' });
    const never = vi.fn();
    expect(
      await verifyTurnstile({
        secret: 's',
        token: 'x'.repeat(2049),
        fetch: never as unknown as typeof fetch,
      }),
    ).toMatchObject({ ok: false });
    expect(never).not.toHaveBeenCalled();
  });
});

describe('contactRateLimitKey', () => {
  it.each([
    ['203.0.113.9', 'contact:203.0.113.9'],
    ['2001:db8:1:2:3:4:5:6', 'contact:2001:db8:1:2::/64'],
    ['2001:0db8:0001:0002:ffff::1', 'contact:2001:db8:1:2::/64'],
    ['2001:db8:1:2::', 'contact:2001:db8:1:2::/64'],
    ['2001:db8::1', 'contact:2001:db8:0:0::/64'],
    ['2001:DB8:1::2:3:4:5', 'contact:2001:db8:1:0::/64'],
    ['::1', 'contact:0:0:0:0::/64'],
    ['[2001:db8:1:2::9]', 'contact:2001:db8:1:2::/64'],
    [null, 'contact:unknown'],
  ])('keys %s as %s', (ip, key) => {
    expect(contactRateLimitKey(ip)).toBe(key);
  });

  it('gives every address of one /64 the same key', () => {
    expect(contactRateLimitKey('2001:db8:aa:bb:1::1')).toBe(
      contactRateLimitKey('2001:db8:aa:bb:ffff:ffff:ffff:ffff'),
    );
    expect(contactRateLimitKey('2001:db8:aa:bb::1')).not.toBe(
      contactRateLimitKey('2001:db8:aa:bc::1'),
    );
  });
});

describe('contact mailer', () => {
  const email: OutgoingEmail = {
    to: 'admin@example.test',
    subject: 'お問い合わせ',
    text: 'SECRET VISITOR TEXT',
    html: '<p>SECRET VISITOR TEXT</p>',
    replyTo: 'visitor@example.com',
  };

  it('prints only the headers of contact mail when email is not configured locally', async () => {
    const lines: string[] = [];
    await consoleEmail((line) => lines.push(line), { hideBody: true }).send(email);
    expect(lines.join('\n')).toContain('To: admin@example.test');
    expect(lines.join('\n')).not.toContain('SECRET VISITOR TEXT');

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const local = contactMailerFor({ BETTER_AUTH_URL: 'http://localhost:8787' } as ServerEnv);
      await local.send(email);
      expect(log).toHaveBeenCalled();
      expect(log.mock.calls.flat().join('\n')).not.toContain('SECRET VISITOR TEXT');
    } finally {
      log.mockRestore();
    }
  });

  it('fails delivery on a deployed instance that cannot send email', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const deployed = contactMailerFor({ BETTER_AUTH_URL: 'https://blog.example' } as ServerEnv);
      await expect(deployed.send(email)).rejects.toThrow(/not configured/);
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});

describe('contact forms', () => {
  let h: Harness;
  let api: ReturnType<typeof createTestApp>;
  let blogId: string;
  let orgBlogId: string;
  let limiterAllows: boolean;
  let env: ServerEnv;
  let siteverifyAnswer: Record<string, unknown>;
  const fetchCalls: string[] = [];

  const verify = (id: string) =>
    h.database.sqlite.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(id);

  const request = (path: string, init: RequestInit & { user?: string; agent?: string } = {}) => {
    const headers = new Headers(init.headers);
    if (init.user) headers.set('x-test-user', init.user);
    if (init.agent) headers.set('x-test-agent', init.agent);
    if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
    headers.set('cf-connecting-ip', '198.51.100.7');
    return api.app.request(path, { ...init, headers }, env);
  };

  const message = (extra: Record<string, unknown> = {}) =>
    json({
      name: 'Visitor',
      email: 'visitor@example.com',
      subject: 'Hello',
      body: 'A question',
      turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX',
      ...extra,
    });

  const contactJobs = () =>
    h.jobs.sent
      .map((s) => s.message)
      .filter((m): m is ContactDeliverJob => m.type === 'contact.deliver');

  beforeEach(async () => {
    h = createHarness({
      contactCaptchaSiteKey: '1x00000000000000000000AA',
      contactEmailAvailable: true,
    });
    h.addUser('admin', 'admin');
    h.addUser('admin2', 'admin');
    const alice = h.addUser('alice');
    h.addUser('bob');
    h.addUser('org-admin');
    h.addUser('org-editor');
    verify('admin');
    verify('alice');
    verify('org-admin');
    verify('org-editor');
    blogId = (
      await h.services.blogs.createUserBlog(alice, {
        handle: 'alice',
        displayName: 'Alice',
        title: 'Alice blog',
      })
    ).blog.id;
    const org = await h.services.blogs.createOrgBlog(alice, {
      handle: 'team',
      displayName: 'Team',
      title: 'Team blog',
    });
    orgBlogId = org.blog.id;
    await h.services.blogs.addOrgMember(alice, orgBlogId, { userId: 'org-admin', role: 'admin' });
    await h.services.blogs.addOrgMember(alice, orgBlogId, { userId: 'org-editor', role: 'editor' });
    api = createTestApp(h);
    limiterAllows = true;
    siteverifyAnswer = { success: true, hostname: 'example.com' };
    fetchCalls.length = 0;
    env = {
      BETTER_AUTH_URL: 'http://localhost:8787',
      TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
      TURNSTILE_SECRET_KEY: TEST_SECRET,
      CONTACT_LIMITER: { limit: async () => ({ success: limiterAllows }) },
    } as unknown as ServerEnv;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetchCalls.push(String(url));
        return siteverify(siteverifyAnswer);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    h.database.close();
  });

  const enableInstance = async () => {
    const res = await request('/api/site/contact', {
      method: 'PUT',
      user: 'admin',
      body: json({ enabled: true, recipientUserIds: ['admin'] }),
    });
    expect(res.status).toBe(200);
  };

  it('is off by default: no page, no submissions', async () => {
    expect(await h.services.contact.getPublicInstanceForm()).toBeNull();
    expect(await h.services.contact.getPublicBlogForm('alice')).toBeNull();
    expect((await request('/api/contact', { method: 'POST', body: message() })).status).toBe(404);
    expect(
      (await request('/api/contact/blogs/alice', { method: 'POST', body: message() })).status,
    ).toBe(404);
    expect((await h.services.site.getSite()).contactForm).toBe(false);
    expect(fetchCalls).toHaveLength(0);
  });

  it('cannot be enabled, and stays closed, without Turnstile keys', async () => {
    const bare = createHarness();
    bare.addUser('admin', 'admin');
    bare.database.sqlite.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run('admin');
    await expect(
      bare.services.contact.updateSettings(
        { via: 'session', userId: 'admin' },
        { kind: 'instance' },
        {
          enabled: true,
          recipientUserIds: ['admin'],
        },
      ),
    ).rejects.toMatchObject({
      code: 'invalid_state',
      details: { reason: 'captcha_not_configured' },
    });
    // Even a form switched on in the database is not shown without the keys.
    bare.database.sqlite.prepare('UPDATE instance_settings SET contact_enabled = 1').run();
    expect(await bare.services.contact.getPublicInstanceForm()).toBeNull();
    expect((await bare.services.site.getSite()).contactForm).toBe(false);
    bare.database.close();
    // A missing secret key on the request side also fails closed.
    await enableInstance();
    env = {} as ServerEnv;
    expect((await request('/api/contact', { method: 'POST', body: message() })).status).toBe(404);
  });

  it('limits email recipients to verified admins / blog owners and admins', async () => {
    const put = (path: string, user: string, ids: string[]) =>
      request(path, { method: 'PUT', user, body: json({ recipientUserIds: ids }) });
    // admin2 is an admin without a verified address; alice is not an admin.
    expect((await put('/api/site/contact', 'admin', ['admin2'])).status).toBe(400);
    expect((await put('/api/site/contact', 'admin', ['alice'])).status).toBe(400);
    const ok = await put('/api/site/contact', 'admin', ['admin']);
    expect(ok.status).toBe(200);
    const settings = (await ok.json()) as {
      recipients: { id: string }[];
      candidates: { id: string }[];
    };
    expect(settings.recipients.map((r) => r.id)).toEqual(['admin']);
    expect(settings.candidates.map((r) => r.id)).toEqual(['admin']);

    const org = `/api/blogs/${orgBlogId}/contact`;
    expect((await put(org, 'alice', ['org-editor'])).status).toBe(400);
    expect((await put(org, 'alice', ['bob'])).status).toBe(400);
    expect((await put(org, 'alice', ['alice', 'org-admin'])).status).toBe(200);
  });

  it('only lets the people who manage a blog change its form, from a web session', async () => {
    const path = `/api/blogs/${blogId}/contact`;
    const body = json({ enabled: true, recipientUserIds: ['alice'] });
    expect((await request(path, { method: 'GET' })).status).toBe(401);
    expect((await request(path, { method: 'GET', user: 'bob' })).status).toBe(403);
    expect((await request(path, { method: 'PUT', user: 'bob', body })).status).toBe(403);
    expect((await request(path, { method: 'PUT', user: 'admin', body })).status).toBe(403);
    expect(
      (
        await request(`/api/blogs/${orgBlogId}/contact`, {
          method: 'PUT',
          user: 'org-editor',
          body,
        })
      ).status,
    ).toBe(403);
    // An agent (MCP / OAuth token) of the owner is refused.
    const agent = await request(path, { method: 'PUT', user: 'alice', agent: 'claude', body });
    expect(agent.status).toBe(403);
    expect(await agent.json()).toMatchObject({ details: { reason: 'session_required' } });
    expect(
      (await request('/api/site/contact', { method: 'PUT', user: 'alice', body })).status,
    ).toBe(403);
    expect((await request(path, { method: 'PUT', user: 'alice', body })).status).toBe(200);
  });

  it('refuses unsafe webhook URLs and needs a delivery method to enable', async () => {
    const put = (body: Record<string, unknown>) =>
      request('/api/site/contact', { method: 'PUT', user: 'admin', body: json(body) });
    for (const url of [
      'http://hooks.example.com/x',
      'https://127.0.0.1/x',
      'https://localhost/x',
    ]) {
      const res = await put({ webhookUrl: url });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ details: { reason: 'webhook_url_refused' } });
    }
    const none = await put({ enabled: true });
    expect(none.status).toBe(400);
    expect(await none.json()).toMatchObject({ details: { reason: 'no_delivery_method' } });
  });

  it('shows a new webhook secret once, masks it later and keeps it out of the audit log', async () => {
    const res = await request('/api/site/contact', {
      method: 'PUT',
      user: 'admin',
      body: json({ webhookUrl: 'https://hooks.example.com/in', webhookFormat: 'generic' }),
    });
    const saved = (await res.json()) as { webhookSecret: string; webhookSecretMasked: string };
    expect(saved.webhookSecret).toMatch(/^whsec_[0-9a-f]{64}$/);
    expect(saved.webhookSecretMasked).toBe(`whsec_••••••••${saved.webhookSecret.slice(-4)}`);

    const again = (await (await request('/api/site/contact', { user: 'admin' })).json()) as Record<
      string,
      unknown
    >;
    expect(again.webhookSecret).toBeUndefined();
    expect(JSON.stringify(again)).not.toContain(saved.webhookSecret);

    // Saving again keeps the key; asking for a new one replaces it.
    const kept = (await (
      await request('/api/site/contact', { method: 'PUT', user: 'admin', body: json({}) })
    ).json()) as { webhookSecret: string | null };
    expect(kept.webhookSecret).toBeNull();
    const rotated = (await (
      await request('/api/site/contact', {
        method: 'PUT',
        user: 'admin',
        body: json({ regenerateWebhookSecret: true }),
      })
    ).json()) as { webhookSecret: string };
    expect(rotated.webhookSecret).toMatch(/^whsec_/);
    expect(rotated.webhookSecret).not.toBe(saved.webhookSecret);

    const audit = h.database.sqlite
      .prepare("SELECT metadata FROM audit_log WHERE action = 'contact.update'")
      .all() as { metadata: string }[];
    expect(audit.length).toBeGreaterThan(0);
    const logged = audit.map((a) => a.metadata).join('\n');
    expect(logged).not.toContain(saved.webhookSecret);
    expect(logged).not.toContain(rotated.webhookSecret);
    expect(logged).not.toContain('/in');
    expect(logged).toContain('hooks.example.com');
  });

  it('makes a new secret when the URL changes and keeps none for Slack / Discord', async () => {
    const put = async (body: Record<string, unknown>) =>
      (await (
        await request('/api/site/contact', { method: 'PUT', user: 'admin', body: json(body) })
      ).json()) as { webhookSecret: string | null; webhookSecretMasked: string | null };
    const first = await put({
      webhookUrl: 'https://hooks.example.com/a',
      webhookFormat: 'generic',
    });
    expect(first.webhookSecret).toMatch(/^whsec_/);
    const moved = await put({ webhookUrl: 'https://hooks.example.com/b' });
    expect(moved.webhookSecret).toMatch(/^whsec_/);
    expect(moved.webhookSecret).not.toBe(first.webhookSecret);
    // Same URL again: the key stays.
    expect((await put({ webhookUrl: 'https://hooks.example.com/b' })).webhookSecret).toBeNull();

    const slack = await put({ webhookFormat: 'slack' });
    expect(slack.webhookSecretMasked).toBeNull();
    const stored = h.database.sqlite
      .prepare('SELECT contact_webhook_secret AS secret FROM instance_settings')
      .get() as { secret: string | null };
    expect(stored.secret).toBeNull();
    const back = await put({ webhookFormat: 'generic' });
    expect(back.webhookSecret).toMatch(/^whsec_/);
    expect([first.webhookSecret, moved.webhookSecret]).not.toContain(back.webhookSecret);
  });

  it('stops a webhook once the admin who set it is demoted, suspended or deleted', async () => {
    const job = (): ContactDeliverJob => ({
      type: 'contact.deliver',
      id: 'job-1',
      form: { kind: 'instance' },
      message: { name: 'n', email: null, subject: 's', body: 'b' },
      receivedAt: h.clock.now().toISOString(),
    });
    await h.services.contact.updateSettings(
      { via: 'session', userId: 'admin' },
      { kind: 'instance' },
      { enabled: true, webhookUrl: 'https://hooks.example.com/in', webhookFormat: 'slack' },
    );
    const plan = () => h.services.contact.planDelivery(job(), { origin: null });
    expect((await plan())?.webhook?.url).toBe('https://hooks.example.com/in');
    const settings = () =>
      h.services.contact.getSettings({ via: 'session', userId: 'admin2' }, { kind: 'instance' });
    expect((await settings()).webhookActive).toBe(true);

    const sql = (q: string) => h.database.sqlite.prepare(q).run();
    sql("UPDATE users SET role = 'member' WHERE id = 'admin'");
    expect((await plan())?.webhook).toBeNull();
    expect((await settings()).webhookActive).toBe(false);
    sql("UPDATE users SET role = 'admin', status = 'suspended' WHERE id = 'admin'");
    expect((await plan())?.webhook).toBeNull();
    sql("UPDATE users SET status = 'active' WHERE id = 'admin'");
    expect((await plan())?.webhook).not.toBeNull();
    sql("DELETE FROM users WHERE id = 'admin'");
    expect((await plan())?.webhook).toBeNull();

    // Another admin entering the URL takes it over.
    await h.services.contact.updateSettings(
      { via: 'session', userId: 'admin2' },
      { kind: 'instance' },
      { webhookUrl: 'https://hooks.example.com/in2' },
    );
    expect((await plan())?.webhook?.url).toBe('https://hooks.example.com/in2');
  });

  it('unpublishes a form that has no destination left that would receive', async () => {
    const admin = { via: 'session' as const, userId: 'admin' };
    await h.services.contact.updateSettings(
      admin,
      { kind: 'instance' },
      {
        enabled: true,
        webhookUrl: 'https://hooks.example.com/in',
        webhookFormat: 'slack',
      },
    );
    expect(await h.services.contact.getPublicInstanceForm()).not.toBeNull();
    expect((await h.services.site.getSite()).contactForm).toBe(true);

    h.database.sqlite.prepare("UPDATE users SET role = 'member' WHERE id = 'admin'").run();
    expect(await h.services.contact.getPublicInstanceForm()).toBeNull();
    expect((await h.services.site.getSite()).contactForm).toBe(false);
    expect((await request('/api/contact', { method: 'POST', body: message() })).status).toBe(404);
    expect(fetchCalls).toHaveLength(0);
    expect(contactJobs()).toHaveLength(0);
    const settings = (await (await request('/api/site/contact', { user: 'admin2' })).json()) as {
      enabled: boolean;
      deliverable: boolean;
      published: boolean;
    };
    expect(settings).toMatchObject({ enabled: true, deliverable: false, published: false });

    // A manager entering a webhook again publishes it.
    await h.services.contact.updateSettings(
      { via: 'session', userId: 'admin2' },
      { kind: 'instance' },
      {
        webhookUrl: 'https://hooks.example.com/in2',
      },
    );
    expect(await h.services.contact.getPublicInstanceForm()).not.toBeNull();
    expect((await request('/api/contact', { method: 'POST', body: message() })).status).toBe(202);
  });

  it('unpublishes a blog form whose only recipient lost the verified address', async () => {
    await request(`/api/blogs/${blogId}/contact`, {
      method: 'PUT',
      user: 'alice',
      body: json({ enabled: true, recipientUserIds: ['alice'] }),
    });
    expect(await h.services.contact.isOpen({ kind: 'blog', blogId })).toBe(true);
    h.database.sqlite.prepare('UPDATE users SET email_verified = 0 WHERE id = ?').run('alice');
    expect(await h.services.contact.isOpen({ kind: 'blog', blogId })).toBe(false);
    expect(await h.services.contact.getPublicBlogForm('alice')).toBeNull();
    expect(
      (await request('/api/contact/blogs/alice', { method: 'POST', body: message() })).status,
    ).toBe(404);
  });

  it('does not count a stopped webhook when enabling a form', async () => {
    await h.services.contact.updateSettings(
      { via: 'session', userId: 'admin' },
      { kind: 'instance' },
      {
        webhookUrl: 'https://hooks.example.com/in',
        webhookFormat: 'slack',
      },
    );
    h.database.sqlite.prepare("UPDATE users SET status = 'suspended' WHERE id = 'admin'").run();
    const res = await request('/api/site/contact', {
      method: 'PUT',
      user: 'admin2',
      body: json({ enabled: true }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ details: { reason: 'no_delivery_method' } });
    expect(
      (
        await h.services.contact.getSettings(
          { via: 'session', userId: 'admin2' },
          { kind: 'instance' },
        )
      ).enabled,
    ).toBe(false);
  });

  it('stops a blog webhook once its setter no longer manages the blog', async () => {
    await h.services.contact.updateSettings(
      { via: 'session', userId: 'org-admin' },
      { kind: 'blog', blogId: orgBlogId },
      { enabled: true, webhookUrl: 'https://hooks.example.com/team', webhookFormat: 'discord' },
    );
    const plan = () =>
      h.services.contact.planDelivery(
        { form: { kind: 'blog', blogId: orgBlogId } },
        { origin: null },
      );
    expect((await plan())?.webhook?.url).toBe('https://hooks.example.com/team');
    h.database.sqlite
      .prepare("UPDATE org_members SET role = 'editor' WHERE user_id = 'org-admin'")
      .run();
    expect((await plan())?.webhook).toBeNull();
    const settings = await h.services.contact.getSettings(
      { via: 'session', userId: 'alice' },
      { kind: 'blog', blogId: orgBlogId },
    );
    expect(settings.webhookActive).toBe(false);
  });

  it('refuses email recipients when the instance cannot send email', async () => {
    const noMail = createHarness({
      contactCaptchaSiteKey: '1x00000000000000000000AA',
      contactEmailAvailable: false,
    });
    try {
      noMail.addUser('root', 'admin');
      noMail.database.sqlite
        .prepare('UPDATE users SET email_verified = 1 WHERE id = ?')
        .run('root');
      const root = { via: 'session' as const, userId: 'root' };
      expect(
        (await noMail.services.contact.getSettings(root, { kind: 'instance' })).emailAvailable,
      ).toBe(false);
      await expect(
        noMail.services.contact.updateSettings(
          root,
          { kind: 'instance' },
          {
            enabled: true,
            recipientUserIds: ['root'],
          },
        ),
      ).rejects.toMatchObject({ code: 'invalid_state', details: { reason: 'email_unavailable' } });
      // A webhook alone still works.
      const saved = await noMail.services.contact.updateSettings(
        root,
        { kind: 'instance' },
        {
          enabled: true,
          webhookUrl: 'https://hooks.example.com/in',
          webhookFormat: 'slack',
        },
      );
      expect(saved.enabled).toBe(true);
    } finally {
      noMail.database.close();
    }
  });

  it('shows the daily count and 本日上限到達 in the settings', async () => {
    await enableInstance();
    const read = async () =>
      (await (await request('/api/site/contact', { user: 'admin' })).json()) as {
        todayCount: number;
        limitReachedToday: boolean;
      };
    expect(await read()).toMatchObject({ todayCount: 0, limitReachedToday: false });
    await request('/api/contact', { method: 'POST', body: message() });
    expect(await read()).toMatchObject({ todayCount: 1, limitReachedToday: false });
    h.database.sqlite
      .prepare('UPDATE contact_daily_counts SET count = ? WHERE form_key = ?')
      .run(CONTACT_DAILY_LIMIT, 'instance');
    expect(await read()).toMatchObject({
      todayCount: CONTACT_DAILY_LIMIT,
      limitReachedToday: true,
    });
    h.clock.advanceMinutes(24 * 60);
    expect(await read()).toMatchObject({ todayCount: 0, limitReachedToday: false });
  });

  it('refuses the test keys on a public deployment and warns when CONTACT_LIMITER is missing', async () => {
    await enableInstance();
    env = { ...env, BETTER_AUTH_URL: 'https://blog.example' } as ServerEnv;
    expect((await request('/api/contact', { method: 'POST', body: message() })).status).toBe(404);

    env = {
      BETTER_AUTH_URL: 'https://blog.example',
      TURNSTILE_SITE_KEY: '0x4AAAAAAA-real',
      TURNSTILE_SECRET_KEY: 'real-secret',
    } as unknown as ServerEnv;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      siteverifyAnswer = { success: true, hostname: 'blog.example', action: 'contact' };
      expect((await request('/api/contact', { method: 'POST', body: message() })).status).toBe(202);
      expect((await request('/api/contact', { method: 'POST', body: message() })).status).toBe(202);
      const warned = warn.mock.calls.filter((c) => String(c[0]).includes('CONTACT_LIMITER'));
      expect(warned).toHaveLength(1);
      siteverifyAnswer = { success: true, hostname: 'blog.example' };
      expect((await request('/api/contact', { method: 'POST', body: message() })).status).toBe(400);
    } finally {
      warn.mockRestore();
    }
  });

  it('keys the burst limit by the /64 of an IPv6 address', async () => {
    await enableInstance();
    const keys: string[] = [];
    env = {
      ...env,
      CONTACT_LIMITER: {
        limit: async ({ key }: { key: string }) => {
          keys.push(key);
          return { success: true };
        },
      },
    } as unknown as ServerEnv;
    await api.app.request(
      '/api/contact',
      {
        method: 'POST',
        body: message(),
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '2001:db8:5:6:a:b:c:d' },
      },
      env,
    );
    expect(keys).toEqual(['contact:2001:db8:5:6::/64']);
  });

  it('accepts a verified message, queues it and keeps it out of D1', async () => {
    await enableInstance();
    expect((await h.services.site.getSite()).contactForm).toBe(true);
    const res = await request('/api/contact', { method: 'POST', body: message() });
    expect(res.status).toBe(202);
    expect(fetchCalls).toEqual(['https://challenges.cloudflare.com/turnstile/v0/siteverify']);
    const jobs = contactJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      form: { kind: 'instance' },
      message: {
        name: 'Visitor',
        email: 'visitor@example.com',
        subject: 'Hello',
        body: 'A question',
      },
    });
    // Only the counter is stored.
    const dump = h.database.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((t) => {
        const name = (t as { name: string }).name;
        return JSON.stringify(h.database.sqlite.prepare(`SELECT * FROM "${name}"`).all());
      })
      .join('\n');
    expect(dump).not.toContain('A question');
    expect(
      h.database.sqlite
        .prepare('SELECT count FROM contact_daily_counts WHERE form_key = ?')
        .get('instance'),
    ).toEqual({ count: 1 });
  });

  it('drops honeypot submissions silently and refuses failed Turnstile checks', async () => {
    await enableInstance();
    const bot = await request('/api/contact', {
      method: 'POST',
      body: message({ website: 'http://spam' }),
    });
    expect(bot.status).toBe(202);
    expect(fetchCalls).toHaveLength(0);
    expect(contactJobs()).toHaveLength(0);

    siteverifyAnswer = { success: false, 'error-codes': ['invalid-input-response'] };
    const failed = await request('/api/contact', { method: 'POST', body: message() });
    expect(failed.status).toBe(400);
    expect(await failed.json()).toMatchObject({ details: { reason: 'captcha_failed' } });
    expect(contactJobs()).toHaveLength(0);
  });

  it('validates lengths and refuses header injection in the email field', async () => {
    await enableInstance();
    expect(
      (await request('/api/contact', { method: 'POST', body: message({ body: 'x'.repeat(5001) }) }))
        .status,
    ).toBe(400);
    expect(
      (await request('/api/contact', { method: 'POST', body: message({ name: 'x'.repeat(101) }) }))
        .status,
    ).toBe(400);
    const injected = await request('/api/contact', {
      method: 'POST',
      body: message({ email: 'a@example.com\nBcc: victim@example.com' }),
    });
    expect(injected.status).toBe(400);
    expect(contactJobs()).toHaveLength(0);
  });

  it('applies the per-IP burst limit and the daily limit per form', async () => {
    await enableInstance();
    limiterAllows = false;
    const burst = await request('/api/contact', { method: 'POST', body: message() });
    expect(burst.status).toBe(429);
    expect(fetchCalls).toHaveLength(0);

    limiterAllows = true;
    h.database.sqlite
      .prepare('INSERT INTO contact_daily_counts (form_key, day, count) VALUES (?, ?, ?)')
      .run('instance', h.clock.now().toISOString().slice(0, 10), CONTACT_DAILY_LIMIT);
    const daily = await request('/api/contact', { method: 'POST', body: message() });
    expect(daily.status).toBe(429);
    expect(daily.headers.get('Retry-After')).toBeTruthy();
    expect(await daily.json()).toMatchObject({ details: { reason: 'contact_daily_limit' } });
    expect(contactJobs()).toHaveLength(0);

    // A new UTC day starts over.
    h.clock.advanceMinutes(24 * 60);
    expect((await request('/api/contact', { method: 'POST', body: message() })).status).toBe(202);
  });

  it('counts the daily limit atomically under parallel submissions', async () => {
    const day = '2026-12-16';
    const counts = await Promise.all(
      Array.from({ length: 20 }, () => h.services.context.repo.hitContactDailyCount('x', day)),
    );
    expect(counts.toSorted((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it('serves blog forms per blog and points to the operator form when it is open', async () => {
    await request(`/api/blogs/${blogId}/contact`, {
      method: 'PUT',
      user: 'alice',
      body: json({ enabled: true, recipientUserIds: ['alice'] }),
    });
    const form = await h.services.contact.getPublicBlogForm('alice');
    expect(form).toMatchObject({
      blog: { handle: 'alice', title: 'Alice blog' },
      instanceFormOpen: false,
    });
    expect(await h.services.contact.getPublicBlogForm('team')).toBeNull();
    await enableInstance();
    expect((await h.services.contact.getPublicBlogForm('alice'))?.instanceFormOpen).toBe(true);
    const res = await request('/api/contact/blogs/alice', { method: 'POST', body: message() });
    expect(res.status).toBe(202);
    expect(contactJobs()[0]?.form).toEqual({ kind: 'blog', blogId });
  });

  describe('delivery', () => {
    const sentMail: OutgoingEmail[] = [];
    const mailer: EmailPort = {
      delivers: true,
      async send(message) {
        sentMail.push(message);
      },
    };
    const requeued: Array<{ job: JobMessage; delaySeconds?: number }> = [];

    const run = async (job: ContactDeliverJob, webhookFetch: typeof fetch) => {
      const ack = vi.fn();
      const retry = vi.fn();
      const queueEnv = {
        BETTER_AUTH_URL: 'https://blog.example',
        JOBS: {
          send: async (j: JobMessage, o?: { delaySeconds?: number }) => {
            requeued.push({ job: j, delaySeconds: o?.delaySeconds });
          },
        },
      } as unknown as ServerEnv;
      await handleQueue(
        {
          queue: 'm-ai-blog-jobs',
          messages: [{ body: job, ack, retry }],
        } as unknown as MessageBatch<JobMessage>,
        queueEnv,
        { services: () => h.services, contact: { mailer, fetch: webhookFetch } },
      );
      return { ack, retry };
    };

    beforeEach(() => {
      sentMail.length = 0;
      requeued.length = 0;
    });

    it('emails the verified recipients with Reply-To and signs the generic webhook', async () => {
      const saved = await h.services.contact.updateSettings(
        { via: 'session', userId: 'admin' },
        { kind: 'instance' },
        {
          enabled: true,
          recipientUserIds: ['admin'],
          webhookUrl: 'https://hooks.example.com/in',
          webhookFormat: 'generic',
        },
      );
      expect(
        (
          await request('/api/contact', {
            method: 'POST',
            body: message({ subject: 'Hi\r\nBcc: x@y.z' }),
          })
        ).status,
      ).toBe(202);
      const posted: Array<{ url: string; init: RequestInit }> = [];
      const webhookFetch = vi.fn(async (url: string, init: RequestInit) => {
        posted.push({ url, init });
        return new Response(null, { status: 204 });
      });
      const { ack } = await run(contactJobs()[0]!, webhookFetch as unknown as typeof fetch);
      expect(ack).toHaveBeenCalled();

      expect(sentMail).toHaveLength(1);
      expect(sentMail[0]).toMatchObject({
        to: 'admin@example.test',
        replyTo: 'visitor@example.com',
      });
      expect(sentMail[0]!.subject).not.toMatch(/[\r\n]/);
      expect(sentMail[0]!.text).toContain('未確認のアドレスです');
      expect(sentMail[0]!.text).toContain('https://blog.example/contact');

      expect(posted).toHaveLength(1);
      expect(posted[0]!.url).toBe('https://hooks.example.com/in');
      expect(posted[0]!.init.redirect).toBe('manual');
      const headers = new Headers(posted[0]!.init.headers);
      const signature = headers.get(CONTACT_SIGNATURE_HEADER)!;
      const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature)!;
      const body = posted[0]!.init.body as string;
      expect(v1).toBe(await hmacHex(saved.webhookSecret!, `${t}.${body}`));
      const job = contactJobs()[0]!;
      expect(job.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(headers.get(CONTACT_DELIVERY_HEADER)).toBe(job.id);
      expect(JSON.parse(body)).toMatchObject({
        id: job.id,
        type: 'contact.message',
        message: { email: 'visitor@example.com', emailVerified: false, body: 'A question' },
      });
      expect(requeued).toHaveLength(0);
    });

    it('retries only the channels that failed', async () => {
      await h.services.contact.updateSettings(
        { via: 'session', userId: 'admin' },
        { kind: 'instance' },
        {
          enabled: true,
          recipientUserIds: ['admin'],
          webhookUrl: 'https://hooks.example.com/in',
          webhookFormat: 'slack',
        },
      );
      await request('/api/contact', { method: 'POST', body: message({ body: '<!channel> hi' }) });
      const bodies: string[] = [];
      const failing = vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(init.body as string);
        return new Response('nope', { status: 500 });
      });
      await run(contactJobs()[0]!, failing as unknown as typeof fetch);
      expect(sentMail).toHaveLength(1);
      expect(JSON.parse(bodies[0]!).text).toContain('&lt;!channel&gt; hi');
      expect(requeued).toHaveLength(1);
      expect(requeued[0]!.job).toMatchObject({
        id: contactJobs()[0]!.id,
        pending: ['webhook'],
        attempt: 2,
      });

      // The retry posts the webhook again but does not email a second time.
      const ok = vi.fn(async () => new Response(null, { status: 200 }));
      await run(requeued[0]!.job as ContactDeliverJob, ok as unknown as typeof fetch);
      expect(ok).toHaveBeenCalledTimes(1);
      expect(sentMail).toHaveLength(1);
    });

    it('does not follow redirects and skips recipients who lost their verified address', async () => {
      await h.services.contact.updateSettings(
        { via: 'session', userId: 'admin' },
        { kind: 'instance' },
        {
          enabled: true,
          recipientUserIds: ['admin'],
          webhookUrl: 'https://hooks.example.com/in',
          webhookFormat: 'discord',
        },
      );
      await request('/api/contact', { method: 'POST', body: message() });
      h.database.sqlite.prepare('UPDATE users SET email_verified = 0 WHERE id = ?').run('admin');
      const redirect = vi.fn(
        async () =>
          new Response(null, { status: 302, headers: { Location: 'https://127.0.0.1/' } }),
      );
      await run(contactJobs()[0]!, redirect as unknown as typeof fetch);
      expect(redirect).toHaveBeenCalledTimes(1);
      expect(sentMail).toHaveLength(0);
      expect(requeued[0]!.job).toMatchObject({ pending: ['webhook'] });
    });
  });
});
