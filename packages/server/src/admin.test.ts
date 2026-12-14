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
    const quota = await h.services.context.repo.reserveAuditQuota({
      entry: { blogId: blog.id, actorUserId: 'alice', action: 'test.quota' },
      since: new Date(0),
      limit: 1,
    });
    expect(quota).not.toBeNull();
    await h.services.context.repo.releaseAuditQuota(quota!, AGENT_PUBLISH_ABORTED_ACTION);
    expect(
      await h.services.context.repo.reserveAuditQuota({
        entry: { blogId: blog.id, actorUserId: 'alice', action: 'test.quota' },
        since: new Date(0),
        limit: 1,
      }),
    ).not.toBeNull();
    await h.services.posts.agentPublish(agent, extra.post.id, { revisionId: extra.revision.id });
  });
});

describe('/api/admin and sign-up endpoints', () => {
  it('gates pending users and non-admins, and hands invites to the auth cookie', async () => {
    const root = await bootstrapped();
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
    expect(await (await api.request('/api/registration')).json()).toEqual({ mode: 'approval' });
    void root;
  });
});
