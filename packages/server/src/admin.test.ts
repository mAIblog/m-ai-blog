import { AGENT_PUBLISH_ABORTED_ACTION, DomainError, type Principal } from '@m-ai-blog/core';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createHarness, createTestApp, type Harness } from './testing.ts';

let h: Harness;

beforeEach(() => {
  h = createHarness();
});

afterEach(() => h.database.close());

const expectDomainError = async (promise: Promise<unknown>, code: string, reason?: string) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DomainError);
  expect((error as DomainError).code).toBe(code);
  if (reason) expect((error as DomainError).details?.reason).toBe(reason);
  return error as DomainError;
};

const setMode = (mode: 'invite' | 'approval' | 'open') =>
  h.services.context.repo.updateInstanceSettings({ registrationMode: mode });

/** An instance whose first admin already exists. */
async function bootstrapped(): Promise<Principal> {
  expect(await h.services.context.repo.claimBootstrap()).toBe(true);
  return h.addUser('root', 'admin');
}

describe('bootstrap guard', () => {
  it('never claims an instance that already has accounts', async () => {
    h.addUser('existing');
    expect(await h.services.context.repo.claimBootstrap()).toBe(false);
    await setMode('open');
    expect(await h.services.registration.admit({ email: 'x@x.test' })).toMatchObject({
      role: 'member',
    });
  });

  it('backfills bootstrapped even when instance_settings has no row (migration 0007)', async () => {
    const { sqlite } = h.database;
    sqlite.exec('DELETE FROM instance_settings');
    h.addUser('existing');
    const sql = readFileSync(
      new URL('../../db/migrations/0007_bootstrap_backfill.sql', import.meta.url),
      'utf8',
    );
    sqlite.exec(sql);
    const row = sqlite.prepare('SELECT bootstrapped FROM instance_settings WHERE id = 1').get() as {
      bootstrapped: number;
    };
    expect(row.bootstrapped).toBe(1);
    // Idempotent and also flips an existing row.
    sqlite.exec('UPDATE instance_settings SET bootstrapped = 0');
    sqlite.exec(sql);
    expect(
      (
        sqlite.prepare('SELECT bootstrapped FROM instance_settings').get() as {
          bootstrapped: number;
        }
      ).bootstrapped,
    ).toBe(1);
  });
});

describe('sign-up admission', () => {
  it('makes exactly one of two concurrent first sign-ups the admin', async () => {
    await setMode('invite');
    const results = await Promise.all([
      h.services.registration.admit({ email: 'a@x.test' }),
      h.services.registration.admit({ email: 'b@x.test' }),
    ]);
    const admins = results.filter((r) => r.allow && r.role === 'admin');
    expect(admins).toHaveLength(1);
    expect(results.filter((r) => !r.allow)).toEqual([{ allow: false, reason: 'invite_required' }]);
  });

  it('requires a usable invite in invite mode and consumes it exactly once', async () => {
    const root = await bootstrapped();
    await setMode('invite');
    expect(await h.services.registration.admit({ email: 'n@x.test' })).toEqual({
      allow: false,
      reason: 'invite_required',
    });
    expect(
      await h.services.registration.admit({ email: 'n@x.test', inviteToken: 'f'.repeat(48) }),
    ).toEqual({ allow: false, reason: 'invite_invalid' });

    const { token, invite, path } = await h.services.admin.createInvite(root, { role: 'admin' });
    expect(path).toBe(`/signup?invite=${token}`);
    expect(invite).not.toHaveProperty('tokenHash');
    expect(await h.services.registration.inspectInvite(token)).toMatchObject({
      valid: true,
      role: 'admin',
    });
    const results = await Promise.all([
      h.services.registration.admit({ email: 'p@x.test', inviteToken: token }),
      h.services.registration.admit({ email: 'q@x.test', inviteToken: token }),
    ]);
    expect(results.filter((r) => r.allow)).toEqual([
      { allow: true, role: 'admin', status: 'active', inviteId: invite.id },
    ]);
    expect(await h.services.registration.inspectInvite(token)).toMatchObject({
      valid: false,
      reason: 'used_up',
    });
  });

  it('binds invites to an email and honours expiry, revocation and multi-use', async () => {
    const root = await bootstrapped();
    await setMode('invite');
    const bound = await h.services.admin.createInvite(root, { email: 'Bound@X.test' });
    expect(
      await h.services.registration.admit({ email: 'other@x.test', inviteToken: bound.token }),
    ).toMatchObject({ allow: false });
    expect(
      await h.services.registration.admit({ email: 'bound@x.test', inviteToken: bound.token }),
    ).toMatchObject({ allow: true, role: 'member' });

    const multi = await h.services.admin.createInvite(root, { maxUses: null, expiresInHours: 1 });
    for (const email of ['m1@x.test', 'm2@x.test']) {
      expect(
        await h.services.registration.admit({ email, inviteToken: multi.token }),
      ).toMatchObject({ allow: true });
    }
    h.clock.advanceMinutes(61);
    expect(
      await h.services.registration.admit({ email: 'm3@x.test', inviteToken: multi.token }),
    ).toMatchObject({ allow: false, reason: 'invite_invalid' });

    const revoked = await h.services.admin.createInvite(root, {});
    await h.services.admin.revokeInvite(root, revoked.invite.id);
    expect(await h.services.registration.inspectInvite(revoked.token)).toMatchObject({
      valid: false,
      reason: 'revoked',
    });
    await expectDomainError(
      h.services.admin.revokeInvite(root, revoked.invite.id),
      'invalid_state',
    );
    const states = (await h.services.admin.listInvites(root)).map((i) => i.state).toSorted();
    expect(states).toEqual(['expired', 'revoked', 'used_up']);
  });

  it('creates pending users in approval mode and tells the admins', async () => {
    const root = await bootstrapped();
    await setMode('approval');
    expect(await h.services.registration.admit({ email: 'w@x.test' })).toEqual({
      allow: true,
      role: 'member',
      status: 'pending',
    });
    const waiting = h.addUser('waiting', 'member', 'pending');
    await h.services.registration.onUserCreated({
      id: 'waiting',
      email: 'waiting@example.test',
      name: 'Waiting',
      status: 'pending',
    });
    const inbox = await h.services.notifications.list(root);
    expect(inbox.items[0]).toMatchObject({ kind: 'user_pending_approval', subjectId: 'waiting' });

    const listed = await h.services.admin.listUsers(root, { status: 'pending' });
    expect(listed).toMatchObject({ total: 1, pendingCount: 1 });
    await expectDomainError(
      h.services.admin.updateUser(root, 'waiting', { status: 'active' }),
      'invalid_state',
      'user_pending',
    );
    const approved = await h.services.admin.approveUser(root, 'waiting');
    expect(approved.status).toBe('active');
    expect((await h.services.notifications.list(waiting)).items[0]?.kind).toBe(
      'registration_approved',
    );
    await expectDomainError(h.services.admin.approveUser(root, 'waiting'), 'invalid_state');

    h.addUser('spam', 'member', 'pending');
    expect(await h.services.admin.rejectUser(root, 'spam')).toEqual({ deleted: 'spam' });
    expect(await h.services.context.repo.getUser('spam')).toBeNull();
  });
});

describe('AdminService', () => {
  it('is for active instance admins with a web session only', async () => {
    const root = await bootstrapped();
    const member = h.addUser('member');
    h.addUser('fallen', 'admin', 'suspended');
    await expectDomainError(h.services.admin.listUsers(member), 'forbidden');
    await expectDomainError(
      h.services.admin.listUsers({ via: 'session', userId: 'fallen' }),
      'forbidden',
    );
    await expectDomainError(
      h.services.admin.createInvite(h.agent('root'), {}),
      'forbidden',
      'session_required',
    );
    await expect(h.services.admin.setRegistrationMode(root, 'open')).resolves.toEqual({
      mode: 'open',
    });
  });

  it('keeps an active admin when two admins demote or suspend each other at once', async () => {
    const root = await bootstrapped();
    const second = h.addUser('second', 'admin');
    const results = await Promise.allSettled([
      h.services.admin.updateUser(root, 'second', { role: 'member' }),
      h.services.admin.updateUser(second, 'root', { status: 'suspended' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((r) => r.status === 'rejected');
    expect(refused?.reason).toMatchObject({
      code: 'invalid_state',
      details: { reason: 'last_admin' },
    });
    const admins = h.database.sqlite
      .prepare("SELECT count(*) AS n FROM users WHERE role = 'admin' AND status = 'active'")
      .get() as { n: number };
    expect(admins.n).toBe(1);
  });

  it('protects the last admin and revokes sessions on suspension', async () => {
    const root = await bootstrapped();
    await expectDomainError(
      h.services.admin.updateUser(root, 'root', { role: 'member' }),
      'forbidden',
      'self_change',
    );
    h.addUser('second', 'admin');
    h.addUser('bob');
    h.database.sqlite
      .prepare(
        "INSERT INTO sessions (id, expires_at, token, user_id) VALUES ('s1', 9999999999999, 't1', 'bob')",
      )
      .run();
    const suspended = await h.services.admin.updateUser(root, 'bob', { status: 'suspended' });
    expect(suspended.status).toBe('suspended');
    const sessions = h.database.sqlite
      .prepare("SELECT count(*) AS n FROM sessions WHERE user_id = 'bob'")
      .get() as { n: number };
    expect(sessions.n).toBe(0);
    await h.services.admin.updateUser(root, 'bob', { status: 'active', role: 'admin' });

    await h.services.admin.updateUser(root, 'second', { status: 'suspended' });
    await h.services.admin.updateUser(root, 'bob', { role: 'member' });
    // root is now the only active admin; another admin cannot take them out either.
    await expectDomainError(
      h.services.admin.updateUser({ via: 'session', userId: 'root' }, 'root', {
        status: 'suspended',
      }),
      'forbidden',
      'self_change',
    );
  });
});

describe('agent publish daily limit', () => {
  it('cannot be exceeded by concurrent calls and releases failed reservations', async () => {
    const alice = h.addUser('alice');
    const { blog } = await h.services.blogs.createUserBlog(alice, {
      handle: 'alice',
      displayName: 'A',
      title: 'A',
    });
    await h.services.agentPolicies.update(alice, blog.id, {
      autoPublishEnabled: true,
      dailyLimit: 2,
    });
    const agent = h.agent('alice', 'claude');
    const drafts = await Promise.all(
      [1, 2, 3].map((i) =>
        h.services.posts.createDraft(agent, { blogId: blog.id, title: `P${i}`, bodyMd: 'x' }),
      ),
    );
    const outcomes = await Promise.allSettled(
      drafts.map((d) =>
        h.services.posts.agentPublish(agent, d.post.id, { revisionId: d.revision.id }),
      ),
    );
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(2);
    const rejected = outcomes.filter((o) => o.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(((rejected[0] as PromiseRejectedResult).reason as DomainError).details).toMatchObject({
      rule: 'daily_limit',
    });

    // A reservation whose publish fails (stale base) is released and does not use the quota.
    await h.services.agentPolicies.update(alice, blog.id, { dailyLimit: 3 });
    const extra = await h.services.posts.createDraft(agent, {
      blogId: blog.id,
      title: 'P4',
      bodyMd: 'x',
    });
    const reserve = () =>
      h.services.context.repo.reserveAgentQuota({
        entry: {
          blogId: blog.id,
          actorUserId: 'alice',
          agentClientId: 'claude',
          action: 'test.quota',
        },
        actions: ['test.quota'],
        since: new Date(0),
        amount: 1,
        userMax: 1,
        blogMax: 1,
      });
    const quota = await reserve();
    expect(quota).not.toBeNull();
    expect(await reserve()).toBeNull();
    await h.services.context.repo.releaseAuditQuota(quota!, AGENT_PUBLISH_ABORTED_ACTION);
    expect(await reserve()).not.toBeNull();
    await h.services.posts.agentPublish(agent, extra.post.id, { revisionId: extra.revision.id });
  });
});

describe('/api/admin and sign-up endpoints', () => {
  it('gates pending users and non-admins, and hands invites to the auth cookie', async () => {
    await bootstrapped();
    h.addUser('member');
    h.addUser('waiting', 'member', 'pending');
    const api = createTestApp(h);

    expect((await api.request('/api/blogs', { user: 'waiting' })).status).toBe(401);
    expect((await api.request('/api/admin/users', { user: 'member' })).status).toBe(403);
    expect((await api.request('/api/admin/users', { user: 'root', agent: 'x' })).status).toBe(403);

    const users = await api.request('/api/admin/users?status=pending', { user: 'root' });
    expect(await users.json()).toMatchObject({ total: 1, users: [{ id: 'waiting' }] });
    const approve = await api.request('/api/admin/users/waiting/approve', {
      method: 'POST',
      user: 'root',
    });
    expect(approve.status).toBe(200);
    expect((await api.request('/api/blogs', { user: 'waiting' })).status).toBe(200);

    const created = await api.request('/api/admin/invites', {
      method: 'POST',
      user: 'root',
      body: JSON.stringify({ email: 'new@x.test', expiresInHours: 24 }),
    });
    expect(created.status).toBe(201);
    const { token } = (await created.json()) as { token: string };
    const inspect = await api.request(`/api/invites/${token}`);
    expect(await inspect.json()).toMatchObject({ valid: true, email: 'new@x.test' });
    const claim = await api.request(`/api/invites/${token}/claim`, { method: 'POST' });
    expect(claim.status).toBe(200);
    expect(claim.headers.get('set-cookie')).toMatch(
      new RegExp(`mab_invite=${token}; Max-Age=3600; Path=/api/auth; HttpOnly; SameSite=Lax`),
    );
    const bad = await api.request(`/api/invites/${'0'.repeat(48)}/claim`, { method: 'POST' });
    expect(bad.status).toBe(410);

    const mode = await api.request('/api/admin/registration', {
      method: 'PUT',
      user: 'root',
      body: JSON.stringify({ mode: 'approval' }),
    });
    expect(await mode.json()).toEqual({ mode: 'approval' });
    expect(await (await api.request('/api/registration')).json()).toEqual({
      mode: 'approval',
      bootstrap: 'done',
    });
  });
});

describe('bootstrap token', () => {
  const TOKEN = 'b'.repeat(40);
  /** Replaces the default harness with one built from this config. */
  const configure = (config: Parameters<typeof createHarness>[0]) => {
    h.database.close();
    h = createHarness(config);
  };

  it('lets only the token holder become the first admin, even in open mode', async () => {
    configure({ bootstrapToken: TOKEN });
    await setMode('open');
    expect(await h.services.registration.getBootstrapState()).toBe('token');
    expect(await h.services.registration.admit({ email: 'a@x.test' })).toEqual({
      allow: false,
      reason: 'bootstrap_required',
    });
    expect(
      await h.services.registration.admit({ email: 'a@x.test', bootstrapToken: 'wrong' }),
    ).toEqual({ allow: false, reason: 'bootstrap_required' });
    // A valid invite does not get around it either (there is no admin to have issued one).
    expect(
      await h.services.registration.admit({ email: 'a@x.test', inviteToken: 'f'.repeat(48) }),
    ).toEqual({ allow: false, reason: 'bootstrap_required' });

    expect(
      await h.services.registration.admit({ email: 'root@x.test', bootstrapToken: TOKEN }),
    ).toEqual({ allow: true, role: 'admin', status: 'active' });
    h.addUser('root', 'admin');
    expect(await h.services.registration.getBootstrapState()).toBe('done');

    // Afterwards the token is irrelevant: the registration mode decides, and it never grants admin.
    expect(await h.services.registration.admit({ email: 'b@x.test' })).toEqual({
      allow: true,
      role: 'member',
      status: 'active',
    });
    expect(
      await h.services.registration.admit({ email: 'c@x.test', bootstrapToken: TOKEN }),
    ).toMatchObject({ allow: true, role: 'member' });
  });

  it('makes exactly one of two concurrent token holders the admin', async () => {
    configure({ bootstrapToken: TOKEN });
    await setMode('invite');
    const results = await Promise.all([
      h.services.registration.admit({ email: 'a@x.test', bootstrapToken: TOKEN }),
      h.services.registration.admit({ email: 'b@x.test', bootstrapToken: TOKEN }),
    ]);
    expect(results.filter((r) => r.allow && r.role === 'admin')).toHaveLength(1);
  });

  it('keeps a public deployment without a token closed', async () => {
    configure({ requireBootstrapToken: true });
    await setMode('open');
    expect(await h.services.registration.getBootstrapState()).toBe('locked');
    expect(await h.services.registration.admit({ email: 'a@x.test', bootstrapToken: 'x' })).toEqual(
      { allow: false, reason: 'bootstrap_required' },
    );
  });

  it('keeps the old first-sign-up behaviour without a token locally', async () => {
    expect(await h.services.registration.getBootstrapState()).toBe('open');
    expect(await h.services.registration.admit({ email: 'a@x.test' })).toMatchObject({
      role: 'admin',
    });
  });

  it('checks the token at /api/bootstrap/claim and hands it to the auth cookie', async () => {
    configure({ bootstrapToken: TOKEN });
    const api = createTestApp(h);
    expect(await (await api.request('/api/registration')).json()).toEqual({
      mode: 'invite',
      bootstrap: 'token',
    });
    const claim = (token: unknown) =>
      api.request('/api/bootstrap/claim', { method: 'POST', body: JSON.stringify({ token }) });

    const wrong = await claim('nope');
    expect(wrong.status).toBe(403);
    expect(wrong.headers.get('set-cookie')).toBeNull();
    expect((await claim(undefined)).status).toBe(403);

    const ok = await claim(TOKEN);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toMatch(
      new RegExp(`mab_bootstrap=${TOKEN}; Max-Age=3600; Path=/api/auth; HttpOnly; SameSite=Lax`),
    );

    await bootstrapped();
    expect((await claim(TOKEN)).status).toBe(410);
    expect(await (await api.request('/api/registration')).json()).toMatchObject({
      bootstrap: 'done',
    });
  });

  it('refuses every claim on a locked public deployment', async () => {
    configure({ requireBootstrapToken: true });
    const api = createTestApp(h);
    const res = await api.request('/api/bootstrap/claim', {
      method: 'POST',
      body: JSON.stringify({ token: 'anything' }),
    });
    expect(res.status).toBe(403);
  });
});
