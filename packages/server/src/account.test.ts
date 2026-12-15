import {
  DomainError,
  sessionPrincipal,
  type EmailPort,
  type OutgoingEmail,
  type Principal,
} from '@m-ai-blog/core';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import type { AccountAuth } from './account-auth.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
import { oauthHelpers } from './oauth/provider.ts';
import { createHarness, createTestApp, createTestServer, type Harness } from './testing.ts';

class CapturingMailer implements EmailPort {
  readonly delivers = true;
  readonly sent: OutgoingEmail[] = [];
  async send(message: OutgoingEmail) {
    this.sent.push(message);
  }
}

const PASSWORD = 'correct horse battery';

/** Stands in for Better Auth: one password, and a session that began at `sessionAt`. */
function stubAuth(state: { sessionAt: Date | null }): AccountAuth {
  return {
    async verifyPassword(_headers, password) {
      return password === PASSWORD;
    },
    sessionCreatedAt: () => state.sessionAt,
    async expiredSessionCookies() {
      return ['better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax'];
    },
  };
}

let h: Harness;
let alice: Principal;
let bob: Principal;
let mailer: CapturingMailer;
let session: { sessionAt: Date | null };

beforeEach(() => {
  h = createHarness();
  h.addUser('root', 'admin');
  alice = h.addUser('alice');
  bob = h.addUser('bob');
  mailer = new CapturingMailer();
  session = { sessionAt: null };
});

afterEach(() => h.database.close());

const count = (sql: string, ...params: string[]) =>
  (h.database.sqlite.prepare(sql).get(...params) as { n: number }).n;

const ownBlog = (principal: Principal, handle: string) =>
  h.services.blogs.createUserBlog(principal, { handle, displayName: handle, title: handle });

const orgBlog = (principal: Principal, handle: string) =>
  h.services.blogs.createOrgBlog(principal, { handle, displayName: handle, title: handle });

async function draft(principal: Principal, blogId: string, slug: string) {
  return h.services.posts.createDraft(principal, {
    blogId,
    slug,
    title: slug,
    bodyMd: `${slug}\n`,
  });
}

async function publishAndDeliver(principal: Principal, blogId: string, slug: string) {
  const { post, revision } = await draft(principal, blogId, slug);
  await h.services.posts.requestReview(principal, post.id, { revisionId: revision.id });
  await h.services.posts.approve(principal, post.id, { revisionId: revision.id });
  h.clock.advanceMinutes(10);
  await h.services.posts.executeFederate({ postId: post.id });
  return post;
}

const png = () => new Uint8Array([137, 80, 78, 71, 1, 2, 3]).buffer;

describe('AccountService.plan', () => {
  it('deletes own and single-member blogs, leaves shared orgs, asks sole owners to hand over', async () => {
    const own = await ownBlog(alice, 'alice');
    await orgBlog(alice, 'solo');
    const shared = await orgBlog(alice, 'shared');
    await h.services.blogs.addOrgMember(alice, shared.blog.id, { userId: 'bob', role: 'owner' });
    const owned = await orgBlog(alice, 'owned');
    await h.services.blogs.addOrgMember(alice, owned.blog.id, { userId: 'bob', role: 'editor' });
    const joined = await orgBlog(bob, 'joined');
    await h.services.blogs.addOrgMember(bob, joined.blog.id, { userId: 'alice', role: 'author' });
    await draft(alice, own.blog.id, 'one');

    const plan = await h.services.accounts.plan(alice);
    const outcome = Object.fromEntries(plan.blogs.map((b) => [b.handle, b.outcome]));
    expect(outcome).toEqual({
      alice: 'delete',
      solo: 'delete',
      shared: 'leave',
      owned: 'transfer_required',
      joined: 'leave',
    });
    expect(plan.blogs.find((b) => b.handle === 'alice')?.postCount).toBe(1);
    expect(plan.blockers).toEqual([
      { reason: 'sole_owner', blogId: owned.blog.id, handle: 'owned' },
    ]);
    expect(plan.confirmation).toEqual({ kind: 'handle', value: 'alice' });
  });

  it('asks for the email address when there is no own blog', async () => {
    const plan = await h.services.accounts.plan(bob);
    expect(plan.confirmation).toEqual({ kind: 'email', value: 'bob@example.test' });
  });

  it('keeps the last active admin', async () => {
    const root = sessionPrincipal('root');
    expect((await h.services.accounts.plan(root)).blockers).toEqual([{ reason: 'last_admin' }]);
    await expect(
      h.services.accounts.deleteAccount(root, { confirmation: 'root@example.test' }),
    ).rejects.toMatchObject({ code: 'invalid_state', details: { reason: 'last_admin' } });
    h.addUser('root2', 'admin');
    expect((await h.services.accounts.plan(root)).blockers).toEqual([]);
  });

  it('refuses agents', async () => {
    await expect(h.services.accounts.plan(h.agent('alice'))).rejects.toMatchObject({
      code: 'forbidden',
    });
  });
});

describe('AccountService.deleteAccount', () => {
  it('keeps an active admin when two admins delete their accounts at once', async () => {
    const root = sessionPrincipal('root');
    const second = h.addUser('second', 'admin');
    const started: string[] = [];
    const results = await Promise.allSettled([
      h.services.accounts.deleteAccount(
        root,
        { confirmation: 'root@example.test' },
        { afterDelete: async () => void started.push('root') },
      ),
      h.services.accounts.deleteAccount(
        second,
        { confirmation: 'second@example.test' },
        { afterDelete: async () => void started.push('second') },
      ),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((r) => r.status === 'rejected');
    expect(refused?.reason).toMatchObject({
      code: 'invalid_state',
      details: { reason: 'last_admin' },
    });
    // The refused deletion stopped before anything outside the database happened.
    expect(started).toHaveLength(1);
    expect(
      count("SELECT count(*) AS n FROM users WHERE role = 'admin' AND status = 'active'"),
    ).toBe(1);
  });

  it('keeps an owner when the two owners of an org delete their accounts at once', async () => {
    const shared = await orgBlog(alice, 'shared');
    await h.services.blogs.addOrgMember(alice, shared.blog.id, { userId: 'bob', role: 'owner' });
    h.addUser('carol');
    await h.services.blogs.addOrgMember(alice, shared.blog.id, { userId: 'carol', role: 'editor' });
    const started: string[] = [];
    const results = await Promise.allSettled([
      h.services.accounts.deleteAccount(
        alice,
        { confirmation: 'alice@example.test' },
        { afterDelete: async () => void started.push('alice') },
      ),
      h.services.accounts.deleteAccount(
        bob,
        { confirmation: 'bob@example.test' },
        { afterDelete: async () => void started.push('bob') },
      ),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((r) => r.status === 'rejected');
    expect(refused?.reason).toMatchObject({
      code: 'invalid_state',
      details: { reason: 'sole_owner', blockers: [{ handle: 'shared' }] },
    });
    expect(started).toHaveLength(1);
    expect(count('SELECT count(*) AS n FROM users WHERE id IN (?, ?)', 'alice', 'bob')).toBe(1);
    expect(
      count(
        "SELECT count(*) AS n FROM org_members m JOIN blogs b ON b.actor_id = m.org_actor_id WHERE b.id = ? AND m.role = 'owner'",
        shared.blog.id,
      ),
    ).toBe(1);
  });

  it('changes nothing when the database refuses a deletion the plan allowed', async () => {
    const second = h.addUser('second', 'admin');
    const own = await ownBlog(second, 'second');
    const asset = await h.services.assets.uploadDirect(second, {
      blogId: own.blog.id,
      filename: 'a.png',
      mime: 'image/png',
      body: png(),
    });
    const team = await orgBlog(second, 'team');
    await h.services.blogs.addOrgMember(second, team.blog.id, { userId: 'bob', role: 'editor' });
    const solo = await orgBlog(second, 'solo');
    // A stale read: the plan believes another owner exists, the batch recounts and refuses.
    const repo = h.services.context.repo;
    const countOrgOwners = repo.countOrgOwners.bind(repo);
    // Only the first plan reads the stale count; the one that explains the refusal reads the truth.
    repo.countOrgOwners = async (orgActorId) => {
      repo.countOrgOwners = countOrgOwners;
      return orgActorId === team.blog.actorId ? 2 : countOrgOwners(orgActorId);
    };
    let deleted = false;
    h.hooks.on('blog:afterDelete', () => {
      deleted = true;
    });
    let after = false;
    await expect(
      h.services.accounts.deleteAccount(
        second,
        { confirmation: 'second' },
        {
          afterDelete: async () => {
            after = true;
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'invalid_state', details: { reason: 'sole_owner' } });
    expect({ deleted, after }).toEqual({ deleted: false, after: false });
    expect(await repo.getUserDetail('second')).toMatchObject({ role: 'admin', status: 'active' });
    expect(await repo.getOrgRole(team.blog.actorId, 'second')).toBe('owner');
    expect(await repo.getBlog(own.blog.id)).not.toBeNull();
    expect(await repo.getBlog(solo.blog.id)).not.toBeNull();
    expect(h.blobs.objects.has(asset.r2Key)).toBe(true);
  });

  it('refuses when someone joined an org that was going to be deleted', async () => {
    const solo = await orgBlog(alice, 'solo');
    // The member arrives between the plan and the deletion.
    const repo = h.services.context.repo;
    await expect(
      h.services.accounts.deleteAccount(
        alice,
        { confirmation: 'alice@example.test' },
        {
          authorize: async () => {
            await repo.addOrgMember({
              orgActorId: solo.blog.actorId,
              userId: 'bob',
              role: 'owner',
            });
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'conflict', details: { reason: 'account_changed' } });
    expect(count('SELECT count(*) AS n FROM users WHERE id = ?', 'alice')).toBe(1);
    expect(await repo.getBlog(solo.blog.id)).not.toBeNull();
  });

  it('changes nothing when re-authentication fails', async () => {
    const root = sessionPrincipal('root');
    h.addUser('second', 'admin');
    const own = await ownBlog(root, 'root');
    const shared = await orgBlog(bob, 'shared');
    await h.services.blogs.addOrgMember(bob, shared.blog.id, { userId: 'root', role: 'owner' });
    let after = false;
    await expect(
      h.services.accounts.deleteAccount(
        root,
        { confirmation: 'root' },
        {
          authorize: async () => {
            throw new DomainError('forbidden', 'confirm it is you first', {
              reason: 'invalid_password',
            });
          },
          afterDelete: async () => {
            after = true;
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'forbidden', details: { reason: 'invalid_password' } });
    const repo = h.services.context.repo;
    expect(after).toBe(false);
    expect(await repo.getUserDetail('root')).toMatchObject({ role: 'admin', status: 'active' });
    expect(await repo.getOrgRole(shared.blog.actorId, 'root')).toBe('owner');
    expect(await repo.getBlog(own.blog.id)).not.toBeNull();
  });

  it('rolls the database back as a whole when a statement of the batch fails', async () => {
    const own = await ownBlog(alice, 'alice');
    // Makes the last statement (the user row) fail inside the transaction.
    h.database.sqlite.exec(
      "CREATE TRIGGER fail_user_delete BEFORE DELETE ON users WHEN old.id = 'alice' BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    await expect(
      h.services.accounts.deleteAccount(alice, { confirmation: 'alice' }),
    ).rejects.toThrow('boom');
    expect(count('SELECT count(*) AS n FROM users WHERE id = ?', 'alice')).toBe(1);
    expect(count('SELECT count(*) AS n FROM blogs WHERE id = ?', own.blog.id)).toBe(1);
  });

  it('closes reports about deleted blogs and forgets the blocks and report texts of the user', async () => {
    const own = await ownBlog(alice, 'alice');
    const post = await publishAndDeliver(alice, own.blog.id, 'hello');
    const about = await h.services.moderation.report(bob, {
      target: { type: 'post', postId: post.id },
      reason: 'abuse',
      comment: 'see this',
    });
    const bobs = await ownBlog(bob, 'bob');
    const bobsPost = await publishAndDeliver(bob, bobs.blog.id, 'mine');
    const filed = await h.services.moderation.report(alice, {
      target: { type: 'post', postId: bobsPost.id },
      reason: 'spam',
      comment: 'written by alice',
    });
    await h.services.moderation.block(
      alice,
      { target: 'bad.example' },
      { origin: 'https://blog.example' },
    );

    await h.services.accounts.deleteAccount(alice, { confirmation: 'alice' });
    const row = (id: string) =>
      h.database.sqlite
        .prepare('SELECT status, snapshot, comment FROM reports WHERE id = ?')
        .get(id) as { status: string; snapshot: string | null; comment: string | null };
    expect(row(about.id)).toMatchObject({
      status: 'resolved',
      snapshot: null,
      comment: 'see this',
    });
    expect(row(filed.id).comment).toBeNull();
    expect(count('SELECT count(*) AS n FROM user_blocks WHERE user_id = ?', 'alice')).toBe(0);
  });

  it('reports clean-up that failed after the account was deleted, and runs the rest', async () => {
    const own = await ownBlog(alice, 'alice');
    await h.services.assets.uploadDirect(alice, {
      blogId: own.blog.id,
      filename: 'a.png',
      mime: 'image/png',
      body: png(),
    });
    h.blobs.delete = async () => {
      throw new Error('r2 is down');
    };
    let emitted = false;
    h.hooks.on('blog:afterDelete', () => {
      emitted = true;
    });
    let after = false;
    const result = await h.services.accounts.deleteAccount(
      alice,
      { confirmation: 'alice' },
      {
        afterDelete: async () => {
          after = true;
        },
      },
    );
    expect(result.incomplete).toEqual(['images']);
    expect({ emitted, after }).toEqual({ emitted: true, after: true });
    expect(count('SELECT count(*) AS n FROM users WHERE id = ?', 'alice')).toBe(0);
  });

  it('removes the account, its blogs, posts, images and memberships; keeps shared orgs', async () => {
    const own = await ownBlog(alice, 'alice');
    const delivered = await publishAndDeliver(alice, own.blog.id, 'hello');
    await draft(alice, own.blog.id, 'draft');
    const asset = await h.services.assets.uploadDirect(alice, {
      blogId: own.blog.id,
      filename: 'a.png',
      mime: 'image/png',
      body: png(),
    });
    expect(h.blobs.objects.has(asset.r2Key)).toBe(true);
    await h.services.follows.followLocal(bob, own.blog.id);

    const shared = await orgBlog(bob, 'shared');
    await h.services.blogs.addOrgMember(bob, shared.blog.id, { userId: 'alice', role: 'editor' });
    // alice approved a scheduled post of the shared org: it waits for another approver now.
    const pending = await draft(bob, shared.blog.id, 'later');
    await h.services.posts.requestReview(bob, pending.post.id, { revisionId: pending.revision.id });
    await h.services.posts.approve(alice, pending.post.id, {
      revisionId: pending.revision.id,
      publishAt: new Date(h.clock.now().getTime() + 24 * 3600_000),
    });

    const events: unknown[] = [];
    h.hooks.on('blog:afterDelete', (payload) => {
      events.push({
        handle: payload.actor.handle,
        federatedPostIds: payload.federatedPostIds,
        reason: payload.reason,
      });
    });

    const result = await h.services.accounts.deleteAccount(alice, { confirmation: '@Alice' });
    expect(result).toEqual({
      deletedBlogs: [{ handle: 'alice', kind: 'user' }],
      leftOrgs: [{ handle: 'shared' }],
      incomplete: [],
    });
    expect(events).toEqual([
      { handle: 'alice', federatedPostIds: [delivered.id], reason: 'account_deleted' },
    ]);

    expect(count('SELECT count(*) AS n FROM users WHERE id = ?', 'alice')).toBe(0);
    expect(count('SELECT count(*) AS n FROM actors WHERE handle = ?', 'alice')).toBe(0);
    expect(count('SELECT count(*) AS n FROM blogs WHERE id = ?', own.blog.id)).toBe(0);
    expect(count('SELECT count(*) AS n FROM posts WHERE blog_id = ?', own.blog.id)).toBe(0);
    expect(count('SELECT count(*) AS n FROM revisions WHERE blog_id = ?', own.blog.id)).toBe(0);
    expect(count('SELECT count(*) AS n FROM assets WHERE blog_id = ?', own.blog.id)).toBe(0);
    expect(h.blobs.objects.has(asset.r2Key)).toBe(false);
    expect(count('SELECT count(*) AS n FROM follows WHERE local_blog_id = ?', own.blog.id)).toBe(0);
    expect(count('SELECT count(*) AS n FROM org_members WHERE user_id = ?', 'alice')).toBe(0);

    // The shared org stays; alice's approval no longer publishes the post.
    expect(count('SELECT count(*) AS n FROM blogs WHERE id = ?', shared.blog.id)).toBe(1);
    const post = await h.services.context.repo.getPost(pending.post.id);
    expect(post).toMatchObject({ status: 'awaiting_approval', scheduledAt: null });
    expect(
      count(
        'SELECT count(*) AS n FROM approvals WHERE approved_by IS NULL AND invalidated_at IS NOT NULL',
      ),
    ).toBe(1);

    // Audit: the deleted blog's rows are gone, the rest no longer name alice.
    expect(count('SELECT count(*) AS n FROM audit_log WHERE blog_id = ?', own.blog.id)).toBe(0);
    expect(count('SELECT count(*) AS n FROM audit_log WHERE actor_user_id = ?', 'alice')).toBe(0);
    const row = h.database.sqlite
      .prepare(
        "SELECT actor_user_id, target_id, metadata FROM audit_log WHERE action = 'account.delete'",
      )
      .get() as { actor_user_id: string | null; target_id: string | null; metadata: string };
    expect(row.actor_user_id).toBeNull();
    expect(row.target_id).toBeNull();
    expect(JSON.parse(row.metadata)).toEqual({ deletedBlogs: 1, leftOrgs: 1, deletedPosts: 2 });
    expect(row.metadata).not.toContain('alice');
    expect(
      count(
        "SELECT count(*) AS n FROM audit_log WHERE action = 'org.leave' AND blog_id = ?",
        shared.blog.id,
      ),
    ).toBe(1);
  });

  it('deletes an org blog the user is the only member of', async () => {
    const solo = await orgBlog(alice, 'solo');
    h.addUser('admin2', 'admin');
    await h.services.accounts.deleteAccount(alice, { confirmation: 'alice@example.test' });
    expect(count('SELECT count(*) AS n FROM blogs WHERE id = ?', solo.blog.id)).toBe(0);
    expect(count('SELECT count(*) AS n FROM orgs')).toBe(0);
  });

  it('refuses while the user is the only owner of an org with other members', async () => {
    const org = await orgBlog(alice, 'team');
    await h.services.blogs.addOrgMember(alice, org.blog.id, { userId: 'bob', role: 'admin' });
    await expect(
      h.services.accounts.deleteAccount(alice, { confirmation: 'alice@example.test' }),
    ).rejects.toMatchObject({ code: 'invalid_state', details: { reason: 'sole_owner' } });
    expect(count('SELECT count(*) AS n FROM users WHERE id = ?', 'alice')).toBe(1);
  });

  it('issues single-use email tokens bound to the user', async () => {
    const { token, email } = await h.services.accounts.issueDeletionToken(alice);
    expect(email).toBe('alice@example.test');
    expect(await h.services.accounts.consumeDeletionToken(bob, token)).toBe(false);
    expect(await h.services.accounts.consumeDeletionToken(alice, token)).toBe(true);
    expect(await h.services.accounts.consumeDeletionToken(alice, token)).toBe(false);
  });
});

describe('/api/account/deletion', () => {
  const api = () => createTestApp(h, { accountAuth: stubAuth(session), mailer: () => mailer });
  const post = (
    body: unknown,
    init: { user?: string; agent?: string; headers?: HeadersInit } = {},
  ) =>
    api().request('/api/account/deletion', {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify(body),
      ...init,
    });

  it('shows the plan to the signed-in user only (never to agents)', async () => {
    await ownBlog(alice, 'alice');
    const res = await api().request('/api/account/deletion', { user: 'alice' });
    expect(res.status).toBe(200);
    const plan = (await res.json()) as Record<string, unknown>;
    expect(plan).toMatchObject({
      confirmation: { kind: 'handle', value: 'alice' },
      blockers: [],
      reauth: { sessionFresh: false, emailDelivery: true },
    });
    expect((await api().request('/api/account/deletion')).status).toBe(401);
    const agent = await api().request('/api/account/deletion', { user: 'alice', agent: 'bot' });
    expect(agent.status).toBe(403);
    const agentDelete = await post({ confirmation: 'alice', password: PASSWORD }, { agent: 'bot' });
    expect(agentDelete.status).toBe(403);
  });

  it('needs re-authentication: a password, a fresh sign-in or the emailed token', async () => {
    await ownBlog(alice, 'alice');
    const stale = await post({ confirmation: 'alice' });
    expect(stale.status).toBe(403);
    expect(await stale.json()).toMatchObject({ details: { reason: 'reauth_required' } });
    const wrong = await post({ confirmation: 'alice', password: 'nope' });
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toMatchObject({ details: { reason: 'invalid_password' } });
    const badToken = await post({ confirmation: 'alice', token: 'f'.repeat(64) });
    expect(await badToken.json()).toMatchObject({ details: { reason: 'invalid_token' } });

    session.sessionAt = h.clock.now();
    const fresh = await post({ confirmation: 'alice' });
    expect(fresh.status).toBe(200);
    expect(await fresh.json()).toMatchObject({ deleted: true });
    expect(fresh.headers.getSetCookie().join('\n')).toContain('Max-Age=0');
    expect(count('SELECT count(*) AS n FROM users WHERE id = ?', 'alice')).toBe(0);
  });

  it('does not take the confirmation or the token from another site', async () => {
    await ownBlog(alice, 'alice');
    const cross = await post(
      { confirmation: 'alice', password: PASSWORD },
      { headers: { Origin: 'https://evil.example' } },
    );
    expect(cross.status).toBe(403);
    const form = await api().request('/api/account/deletion', {
      method: 'POST',
      user: 'alice',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ confirmation: 'alice', password: PASSWORD }),
    });
    expect(form.status).toBe(415);
    expect(count('SELECT count(*) AS n FROM users WHERE id = ?', 'alice')).toBe(1);
  });

  it('stops answering after repeated wrong passwords', async () => {
    await ownBlog(alice, 'alice');
    for (let i = 0; i < 5; i += 1) {
      expect((await post({ confirmation: 'alice', password: 'nope' })).status).toBe(403);
    }
    const locked = await post({ confirmation: 'alice', password: PASSWORD });
    expect(locked.status).toBe(429);
    expect(await locked.json()).toMatchObject({ details: { reason: 'too_many_attempts' } });
    expect(count('SELECT count(*) AS n FROM users WHERE id = ?', 'alice')).toBe(1);
  });

  it('checks at most 5 passwords even when the guesses arrive together', async () => {
    await ownBlog(alice, 'alice');
    let checked = 0;
    const slow: AccountAuth = {
      ...stubAuth(session),
      async verifyPassword() {
        checked += 1;
        // Let the other requests run while this check is in flight.
        await sleep(5);
        return false;
      },
    };
    const app = createTestApp(h, { accountAuth: slow, mailer: () => mailer });
    const statuses = await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        const res = await app.request('/api/account/deletion', {
          method: 'POST',
          user: 'alice',
          body: JSON.stringify({ confirmation: 'alice', password: `guess-${i}` }),
        });
        return res.status;
      }),
    );
    expect(checked).toBe(5);
    expect(statuses.filter((s) => s === 403)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
  });

  it('starts counting again after a success or once the window has passed', async () => {
    await ownBlog(alice, 'alice');
    const { repo } = h.services.context;
    for (let i = 1; i <= 4; i += 1) {
      expect((await post({ confirmation: 'alice', password: 'nope' })).status).toBe(403);
    }
    h.clock.advanceMinutes(16);
    expect(await repo.hitReauthAttempt('alice', h.clock.now(), 15 * 60_000)).toBe(1);
    await repo.clearReauthAttempts('alice');
    expect(await repo.hitReauthAttempt('alice', h.clock.now(), 15 * 60_000)).toBe(1);
    expect(await repo.hitReauthAttempt('alice', h.clock.now(), 15 * 60_000)).toBe(2);
  });

  it('keeps the token when the confirmation is mistyped', async () => {
    await ownBlog(alice, 'alice');
    const sent = await api().request('/api/account/deletion/email', {
      method: 'POST',
      user: 'alice',
      body: '{}',
    });
    expect(sent.status).toBe(200);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]!.to).toBe('alice@example.test');
    const link = /https?:\/\/\S+delete_token=([0-9a-f]{64})#account-delete/.exec(
      mailer.sent[0]!.text,
    );
    expect(link).not.toBeNull();
    const token = link![1]!;

    const typo = await post({ confirmation: 'alicee', token });
    expect(typo.status).toBe(400);
    const done = await post({ confirmation: 'alice', token });
    expect(done.status).toBe(200);
    expect(count('SELECT count(*) AS n FROM users WHERE id = ?', 'alice')).toBe(0);
  });

  it('answers 409 with the blockers', async () => {
    const org = await orgBlog(alice, 'team');
    await h.services.blogs.addOrgMember(alice, org.blog.id, { userId: 'bob', role: 'author' });
    const res = await post({ confirmation: 'alice@example.test', password: PASSWORD });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      details: { reason: 'sole_owner', blockers: [{ reason: 'sole_owner', handle: 'team' }] },
    });
  });

  it('revokes agent connections (grants and their tokens)', async () => {
    await ownBlog(alice, 'alice');
    const server = createTestServer(h, 'http://localhost:3000', {
      accountAuth: stubAuth(session),
      mailer: () => mailer,
    });
    const helpers = await oauthHelpers(server.env, server.origin);
    const client = await helpers.createClient({
      redirectUris: ['http://localhost:9999/callback'],
      tokenEndpointAuthMethod: 'none',
      clientName: 'Agent',
    });
    const authorize = new URL('/oauth/authorize', server.origin);
    authorize.search = new URLSearchParams({
      response_type: 'code',
      client_id: client.clientId,
      redirect_uri: 'http://localhost:9999/callback',
      scope: 'posts:read',
      state: 's',
      code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
      code_challenge_method: 'S256',
    }).toString();
    const request = await helpers.parseAuthRequest(new Request(authorize));
    await helpers.completeAuthorization({
      request,
      userId: 'alice',
      scope: ['posts:read'],
      props: { userId: 'alice', clientId: client.clientId, blogIds: [], scopes: ['posts:read'] },
      metadata: {},
    });
    expect((await helpers.listUserGrants('alice')).items).toHaveLength(1);

    const res = await server.fetch(`${server.origin}/api/account/deletion`, {
      method: 'POST',
      headers: {
        'x-test-user': 'alice',
        'Content-Type': 'application/json',
        Origin: server.origin,
      },
      body: JSON.stringify({ confirmation: 'alice', password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    expect((await helpers.listUserGrants('alice')).items).toHaveLength(0);
  });
});

describe('/api/blogs/:id/export', () => {
  it('gives the owner a zip of the Markdown and images', async () => {
    const own = await ownBlog(alice, 'alice');
    const published = await publishAndDeliver(alice, own.blog.id, 'hello');
    // A later draft of a published post: both versions are in the archive.
    const current = await h.services.posts.getPost(alice, published.id);
    await h.services.posts.updateDraft(alice, published.id, {
      baseRevisionId: current.revision.id,
      title: 'Hello again',
      bodyMd: 'second version\n',
    });
    await h.services.posts.createDraft(alice, {
      blogId: own.blog.id,
      slug: 'zenn',
      title: 'Zenn',
      bodyMd: '---\ntitle: "Zenn"\nemoji: "x"\n---\nbody\n',
    });
    const asset = await h.services.assets.uploadDirect(alice, {
      blogId: own.blog.id,
      filename: 'a.png',
      mime: 'image/png',
      body: png(),
    });

    const res = await createTestApp(h).request(`/api/blogs/${own.blog.id}/export`, {
      user: 'alice',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/zip');
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="alice-export.zip"');
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(strFromU8(files['posts/hello.md']!)).toBe(
      '---\ntitle: "Hello again"\n---\n\nsecond version\n',
    );
    expect(strFromU8(files['posts/hello.published.md']!)).toBe(
      '---\ntitle: "hello"\n---\n\nhello\n',
    );
    expect(strFromU8(files['posts/zenn.md']!)).toBe('---\ntitle: "Zenn"\nemoji: "x"\n---\nbody\n');
    expect([...files[`media/${asset.r2Key}`]!]).toEqual([...new Uint8Array(png())]);
    const manifest = JSON.parse(strFromU8(files['export.json']!)) as {
      blog: { handle: string };
      posts: Array<{ slug: string; status: string }>;
      media: unknown[];
    };
    expect(manifest.blog.handle).toBe('alice');
    expect(manifest.posts.map((p) => p.slug).toSorted()).toEqual(['hello', 'zenn']);
    expect(manifest.media).toHaveLength(1);
  });

  it('is not open to other users, org authors or agents', async () => {
    const own = await ownBlog(alice, 'alice');
    const app = createTestApp(h);
    expect((await app.request(`/api/blogs/${own.blog.id}/export`, { user: 'bob' })).status).toBe(
      404,
    );
    expect(
      (await app.request(`/api/blogs/${own.blog.id}/export`, { user: 'alice', agent: 'bot' }))
        .status,
    ).toBe(403);
    const org = await orgBlog(alice, 'team');
    await h.services.blogs.addOrgMember(alice, org.blog.id, { userId: 'bob', role: 'author' });
    expect((await app.request(`/api/blogs/${org.blog.id}/export`, { user: 'bob' })).status).toBe(
      403,
    );
  });
});
