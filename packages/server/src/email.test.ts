import { sessionPrincipal, type EmailPort, type OutgoingEmail } from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createApp } from './app.ts';
import { cloudflareEmail, consoleEmail, emailDelivers, parseMailFrom } from './email.ts';
import type { ServerEnv } from './env.ts';
import { createHarness, type Harness } from './testing.ts';

describe('parseMailFrom', () => {
  it('reads "Name <address>" and bare addresses', () => {
    expect(parseMailFrom('mAIblog <noreply@maiblog.dev>')).toEqual({
      name: 'mAIblog',
      email: 'noreply@maiblog.dev',
    });
    expect(parseMailFrom('"m AI" <a@b.dev>')).toEqual({ name: 'm AI', email: 'a@b.dev' });
    expect(parseMailFrom('noreply@maiblog.dev')).toEqual({
      name: 'mAIblog',
      email: 'noreply@maiblog.dev',
    });
    expect(parseMailFrom('')).toBeNull();
    expect(parseMailFrom(undefined)).toBeNull();
    expect(parseMailFrom('not an address')).toBeNull();
  });

  it('only counts as delivering with both the binding and a valid MAIL_FROM', () => {
    const binding = { send: async () => ({ messageId: 'm' }) } as unknown as SendEmail;
    expect(emailDelivers({ EMAIL: binding, MAIL_FROM: 'noreply@maiblog.dev' })).toBe(true);
    expect(emailDelivers({ EMAIL: binding })).toBe(false);
    expect(emailDelivers({ MAIL_FROM: 'noreply@maiblog.dev' })).toBe(false);
  });
});

describe('cloudflareEmail', () => {
  it('sends a message builder through the send_email binding', async () => {
    const calls: unknown[] = [];
    const binding = {
      send: async (message: unknown) => {
        calls.push(message);
        return { messageId: 'id-1' };
      },
    } as unknown as SendEmail;
    await cloudflareEmail(binding, { name: 'mAIblog', email: 'noreply@maiblog.dev' }).send({
      to: 'a@x.test',
      subject: 'Hello',
      text: 'plain',
      html: '<p>html</p>',
    });
    expect(calls).toEqual([
      {
        from: { name: 'mAIblog', email: 'noreply@maiblog.dev' },
        to: 'a@x.test',
        subject: 'Hello',
        text: 'plain',
        html: '<p>html</p>',
      },
    ]);
  });

  it('the console adapter prints the link instead of sending', async () => {
    const lines: string[] = [];
    const port = consoleEmail((line) => lines.push(line));
    expect(port.delivers).toBe(false);
    await port.send({ to: 'a@x.test', subject: 'S', text: 'open https://x.test/link', html: '' });
    expect(lines.join('\n')).toContain('https://x.test/link');
  });
});

let h: Harness;
let sent: OutgoingEmail[];

const app = (mailer: EmailPort) => {
  const created = createApp({
    services: () => h.services,
    resolvePrincipal: async (c) => {
      const id = c.req.header('x-test-user');
      return id ? sessionPrincipal(id) : null;
    },
    mailer: () => mailer,
  });
  const env = { BETTER_AUTH_URL: 'https://blog.example.test' } as ServerEnv;
  return (path: string, body: unknown) =>
    created.request(
      path,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-user': 'root' },
        body: JSON.stringify(body),
      },
      env,
    );
};

const capturing = (delivers = true): EmailPort => ({
  delivers,
  async send(message) {
    sent.push(message);
  },
});

beforeEach(async () => {
  h = createHarness();
  sent = [];
  expect(await h.services.context.repo.claimBootstrap()).toBe(true);
  h.addUser('root', 'admin');
});

afterEach(() => h.database.close());

describe('POST /api/admin/invites with sendEmail', () => {
  it('emails the sign-up link to the bound address', async () => {
    const res = await app(capturing())('/api/admin/invites', {
      email: 'guest@example.test',
      sendEmail: true,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { path: string; emailDelivery: string };
    expect(body.emailDelivery).toBe('sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('guest@example.test');
    expect(sent[0]?.text).toContain(`https://blog.example.test${body.path}`);
  });

  it('reports "logged" when the instance has no sender', async () => {
    const res = await app(capturing(false))('/api/admin/invites', {
      email: 'guest@example.test',
      sendEmail: true,
    });
    expect(((await res.json()) as { emailDelivery: string }).emailDelivery).toBe('logged');
  });

  it('needs an address', async () => {
    const res = await app(capturing())('/api/admin/invites', { sendEmail: true });
    expect(res.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it('keeps the invite when the mail is refused', async () => {
    const failing: EmailPort = {
      delivers: true,
      async send() {
        throw new Error('boom');
      },
    };
    const res = await app(failing)('/api/admin/invites', {
      email: 'guest@example.test',
      sendEmail: true,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { path: string; emailDelivery: string };
    expect(body.emailDelivery).toBe('failed');
    expect(body.path).toContain('/signup?invite=');
  });
});

describe('verified email requirement (config.requireVerifiedEmail)', () => {
  const verify = (id: string) =>
    h.database.sqlite.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(id);

  it('blocks invites and post approval until the address is verified', async () => {
    h = createHarness({ requireVerifiedEmail: true });
    expect(await h.services.context.repo.claimBootstrap()).toBe(true);
    const root = h.addUser('root', 'admin');
    await expect(h.services.admin.createInvite(root, {})).rejects.toMatchObject({
      code: 'forbidden',
      details: { reason: 'email_unverified' },
    });

    const { blog } = await h.services.blogs.createUserBlog(root, {
      handle: 'root',
      displayName: 'Root',
      title: 'Root',
    });
    const { post, revision } = await h.services.posts.createDraft(root, {
      blogId: blog.id,
      slug: 'hello',
      title: 'Hello',
      bodyMd: 'body\n',
    });
    await h.services.posts.requestReview(root, post.id, { revisionId: revision.id });
    await expect(
      h.services.posts.approve(root, post.id, { revisionId: revision.id }),
    ).rejects.toMatchObject({ details: { reason: 'email_unverified' } });

    verify('root');
    await h.services.admin.createInvite(root, {});
    await h.services.posts.approve(root, post.id, { revisionId: revision.id });
  });

  it('is off by default (no email sending configured)', async () => {
    const root = sessionPrincipal('root');
    await expect(h.services.admin.createInvite(root, {})).resolves.toBeTruthy();
  });
});

describe('verified email also gates agent and delegated publishing', () => {
  const verify = (id: string) =>
    h.database.sqlite.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(id);
  const refusal = (promise: Promise<unknown>) =>
    expect(promise).rejects.toMatchObject({
      code: 'forbidden',
      details: { reason: 'email_unverified' },
    });

  it('agentPublish needs the authorizing user to be verified', async () => {
    h = createHarness({ requireVerifiedEmail: true });
    const alice = h.addUser('alice');
    const { blog } = await h.services.blogs.createUserBlog(alice, {
      handle: 'alice',
      displayName: 'A',
      title: 'A',
    });
    await h.services.agentPolicies.update(alice, blog.id, { autoPublishEnabled: true });
    const agent = h.agent('alice', 'claude');
    const { post, revision } = await h.services.posts.createDraft(agent, {
      blogId: blog.id,
      title: 'Post',
      bodyMd: 'body\n',
    });
    await refusal(h.services.posts.agentPublish(agent, post.id, { revisionId: revision.id }));
    verify('alice');
    await expect(
      h.services.posts.agentPublish(agent, post.id, { revisionId: revision.id }),
    ).resolves.toBeTruthy();
  });

  it('publish grants need a verified grantor, at creation and when the delegate publishes', async () => {
    h = createHarness({ requireVerifiedEmail: true });
    const owner = h.addUser('owner');
    const org = await h.services.blogs.createOrgBlog(owner, {
      handle: 'team',
      displayName: 'Team',
      title: 'Team',
    });
    const draft = await h.services.posts.createDraft(owner, {
      blogId: org.blog.id,
      slug: 'hello',
      title: 'Hello',
      bodyMd: 'v1\n',
    });
    const grant = (operations: ('suggest' | 'edit' | 'publish')[]) =>
      h.services.delegation.createGrant(owner, draft.post.id, {
        granteeActorUri: 'https://b.example/users/org',
        operations,
        expiresAt: new Date(h.clock.now().getTime() + 86_400_000),
      });
    await refusal(grant(['edit', 'publish']));
    // Grants without publish are fine.
    await expect(grant(['suggest', 'edit'])).resolves.toBeTruthy();

    verify('owner');
    await grant(['publish']);
    const verified = {
      signerActorUri: 'https://b.example/users/bob',
      orgActorUri: 'https://b.example/users/org',
      signerIsMember: true,
    };
    const { delegate } = await h.services.delegation.authorize(verified, {
      postId: draft.post.id,
      action: 'publish',
      ifMatch: draft.revision.id,
    });
    // The grantor's address stops being verified (e.g. after an email change).
    h.database.sqlite.prepare('UPDATE users SET email_verified = 0').run();
    await refusal(
      h.services.posts.delegatedPublish(delegate, draft.post.id, { revisionId: draft.revision.id }),
    );
  });
});
