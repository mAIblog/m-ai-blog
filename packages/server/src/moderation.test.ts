import {
  DomainError,
  matchesBlockRules,
  normalizeActorUri,
  normalizeDomain,
  type Principal,
  type RemoteActorRecord,
} from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createHarness, createTestApp, type Harness } from './testing.ts';

let h: Harness;
let alice: Principal;
let bob: Principal;
let root: Principal;

beforeEach(() => {
  h = createHarness();
  root = h.addUser('root', 'admin');
  alice = h.addUser('alice');
  bob = h.addUser('bob');
});

afterEach(() => h.database.close());

const reasonOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DomainError);
  return (error as DomainError).details?.reason ?? (error as DomainError).code;
};

const blogOf = (principal: Principal, handle: string) =>
  h.services.blogs.createUserBlog(principal, {
    handle,
    displayName: handle,
    title: `${handle}'s blog`,
  });

async function publishPost(principal: Principal, blogId: string, slug: string) {
  const { post, revision } = await h.services.posts.createDraft(principal, {
    blogId,
    slug,
    title: `Title ${slug}`,
    bodyMd: 'body\n',
  });
  await h.services.posts.requestReview(principal, post.id, { revisionId: revision.id });
  await h.services.posts.approve(principal, post.id, { revisionId: revision.id });
  h.clock.advanceMinutes(10);
  await h.services.posts.executeFederate({ postId: post.id });
  return post;
}

const remoteActor = (name: string, host = 'remote.example'): Promise<RemoteActorRecord> =>
  h.services.context.repo.upsertRemoteActor({
    uri: `https://${host}/users/${name}`,
    handle: name,
    host,
    type: 'Person',
    displayName: name,
    url: null,
    inboxUrl: null,
    sharedInboxUrl: null,
    softwareName: null,
    fetchedAt: null,
  });

const inboxItem = async (userId: string, author: RemoteActorRecord, n: number) =>
  (await h.services.context.repo.saveAuthoredInboxItem({
    userId,
    remoteActorId: author.id,
    authorUri: author.uri,
    activityType: 'Create',
    objectUri: `${author.uri}/posts/${n}`,
    url: null,
    title: `post ${n}`,
    summary: null,
    contentHtml: null,
    publishedAt: new Date(h.clock.now().getTime() + n),
  }))!;

describe('block rules', () => {
  it('normalizes domains and actor URIs', () => {
    expect(normalizeDomain(' *.Evil.Example. ')).toBe('evil.example');
    expect(normalizeDomain('https://EVIL.example:8443/users/x')).toBe('evil.example');
    expect(normalizeDomain('bücher.example')).toBe('xn--bcher-kva.example');
    for (const bad of ['', 'localhost', '127.0.0.1', '[::1]', 'a b']) {
      expect(normalizeDomain(bad), bad).toBeNull();
    }
    expect(normalizeActorUri('https://Social.Example./users/a#main')).toBe(
      'https://social.example/users/a',
    );
    expect(normalizeActorUri('javascript:alert(1)')).toBeNull();
  });

  it('matches subdomains and exact accounts only', () => {
    const rules = [
      { kind: 'domain' as const, value: 'evil.example' },
      { kind: 'actor' as const, value: 'https://social.example/users/m' },
    ];
    expect(matchesBlockRules('https://a.evil.example:8443/u', rules)).toBe(true);
    expect(matchesBlockRules('https://notevil.example/u', rules)).toBe(false);
    expect(matchesBlockRules('http://SOCIAL.example./users/m', rules)).toBe(true);
    expect(matchesBlockRules('https://social.example/users/other', rules)).toBe(false);
    expect(matchesBlockRules('not a url', rules)).toBe(false);
  });
});

describe('user blocks', () => {
  it('blocks servers and accounts, never this instance, and only unblocks your own', async () => {
    const origin = { origin: 'https://blog.example' };
    const domain = await h.services.moderation.block(alice, { target: '*.Spam.Example' }, origin);
    expect(domain).toMatchObject({ kind: 'domain', value: 'spam.example' });
    // Without federation an account URL is stored as given (normalized).
    const account = await h.services.moderation.block(
      alice,
      { target: 'https://Social.example/users/m' },
      origin,
    );
    expect(account).toMatchObject({ kind: 'actor', value: 'https://social.example/users/m' });
    // Same block again: the existing row.
    expect((await h.services.moderation.block(alice, { target: 'spam.example' }, origin)).id).toBe(
      domain.id,
    );
    expect(
      await reasonOf(h.services.moderation.block(alice, { target: 'blog.example' }, origin)),
    ).toBe('local_target');
    expect(await reasonOf(h.services.moderation.block(alice, { target: 'example' }, origin))).toBe(
      'invalid_block_target',
    );
    expect(await reasonOf(h.services.moderation.block(alice, { remoteActorId: 'nope' }))).toBe(
      'not_found',
    );
    // bob cannot see or remove alice's blocks.
    expect(await h.services.moderation.listBlocks(bob)).toEqual([]);
    expect(await reasonOf(h.services.moderation.unblock(bob, domain.id))).toBe('not_found');
    await h.services.moderation.unblock(alice, domain.id);
    expect((await h.services.moderation.listBlocks(alice)).map((b) => b.id)).toEqual([account.id]);
    // Agents cannot block on the user's behalf.
    expect(
      await reasonOf(h.services.moderation.block(h.agent('alice'), { target: 'x.example' })),
    ).toBe('session_required');
  });

  it('filters the timeline by the blocks of the user and the suspended servers', async () => {
    const carol = await remoteActor('carol');
    const dave = await remoteActor('dave', 'other.example');
    await inboxItem('alice', carol, 1);
    await inboxItem('alice', dave, 2);
    expect((await h.services.follows.timeline(alice)).map((i) => i.title)).toEqual([
      'post 2',
      'post 1',
    ]);
    // A rule stored directly (no cleanup ran): the timeline still hides it.
    await h.services.context.repo.insertUserBlock({
      userId: 'alice',
      kind: 'actor',
      value: carol.uri,
    });
    expect((await h.services.follows.timeline(alice)).map((i) => i.title)).toEqual(['post 2']);
    await h.services.context.repo.insertDomainBlock({
      domain: 'other.example',
      severity: 'suspend',
      reason: null,
      createdByUserId: 'root',
    });
    expect(await h.services.follows.timeline(alice)).toEqual([]);
  });
});

describe('reports', () => {
  it('files one open report per reporter and target and tells the admins', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const post = await publishPost(alice, blog.id, 'hello');
    const first = await h.services.moderation.report(bob, {
      target: { type: 'post', postId: post.id },
      reason: 'spam',
      comment: '  ads everywhere  ',
    });
    expect(first.created).toBe(true);
    const again = await h.services.moderation.report(bob, {
      target: { type: 'post', postId: post.id },
      reason: 'abuse',
    });
    expect(again).toMatchObject({ id: first.id, created: false });
    const notices = await h.services.notifications.list(root);
    expect(notices.items.map((n) => [n.kind, n.data?.title])).toEqual([
      ['report_created', 'Title hello'],
    ]);
    const { reports, openCount } = await h.services.moderation.listReports(root);
    expect(openCount).toBe(1);
    expect(reports[0]).toMatchObject({
      targetType: 'post',
      reason: 'spam',
      comment: 'ads everywhere',
      targetUser: { id: 'alice' },
      reporter: { id: 'bob' },
      postState: 'published',
      snapshot: { url: '/@alice/hello' },
    });
  });

  it('refuses what cannot be reported', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const post = await publishPost(alice, blog.id, 'hello');
    const { post: draft } = await h.services.posts.createDraft(alice, {
      blogId: blog.id,
      title: 'draft',
      bodyMd: 'x',
    });
    const report = (
      principal: Principal,
      target: Parameters<typeof h.services.moderation.report>[1]['target'],
      reason = 'spam' as const,
    ) => h.services.moderation.report(principal, { target, reason });
    expect(await reasonOf(report(alice, { type: 'post', postId: post.id }))).toBe('own_content');
    // Drafts are not public: not found, as if they did not exist.
    expect(await reasonOf(report(bob, { type: 'post', postId: draft.id }))).toBe('not_found');
    expect(
      await reasonOf(
        h.services.moderation.report(bob, {
          target: { type: 'post', postId: post.id },
          reason: 'other',
        }),
      ),
    ).toBe('comment_required');
    // Someone else's timeline item is not found (IDOR).
    const carol = await remoteActor('carol');
    const item = await inboxItem('alice', carol, 1);
    expect(await reasonOf(report(bob, { type: 'remote_object', inboxItemId: item.id }))).toBe(
      'not_found',
    );
    const own = await report(alice, { type: 'remote_object', inboxItemId: item.id });
    expect(own.created).toBe(true);
    expect(
      await reasonOf(report(h.agent('bob'), { type: 'remote_actor', remoteActorId: carol.id })),
    ).toBe('session_required');
  });

  it('limits how many reports one user can file', async () => {
    for (let i = 0; i < 5; i += 1) {
      const actor = await remoteActor(`spam${i}`);
      await h.services.moderation.report(bob, {
        target: { type: 'remote_actor', remoteActorId: actor.id },
        reason: 'spam',
      });
    }
    const sixth = await remoteActor('spam5');
    const error = await h.services.moderation
      .report(bob, { target: { type: 'remote_actor', remoteActorId: sixth.id }, reason: 'spam' })
      .catch((e: unknown) => e as DomainError);
    expect(error).toMatchObject({ code: 'rate_limited', details: { reason: 'report_limit' } });
    // Other users are not affected; after an hour bob can report again.
    await h.services.moderation.report(alice, {
      target: { type: 'remote_actor', remoteActorId: sixth.id },
      reason: 'spam',
    });
    h.clock.advanceMinutes(61);
    await h.services.moderation.report(bob, {
      target: { type: 'remote_actor', remoteActorId: sixth.id },
      reason: 'spam',
    });
  });

  it('lets only admins list and handle reports', async () => {
    expect(await reasonOf(h.services.moderation.listReports(bob))).toBe('forbidden');
    expect(await reasonOf(h.services.moderation.listReports(h.agent('root')))).toBe(
      'session_required',
    );
    expect(await reasonOf(h.services.moderation.listDomainBlocks(alice))).toBe('forbidden');
  });

  it('unpublishes a reported post and closes every open report of it', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const post = await publishPost(alice, blog.id, 'hello');
    const carl = h.addUser('carl');
    const one = await h.services.moderation.report(bob, {
      target: { type: 'post', postId: post.id },
      reason: 'illegal',
    });
    const two = await h.services.moderation.report(carl, {
      target: { type: 'post', postId: post.id },
      reason: 'spam',
    });
    const closed = await h.services.moderation.resolveReport(root, one.id, {
      action: 'unpublish_post',
      note: 'removed',
    });
    expect(closed).toMatchObject({ status: 'resolved', resolutionAction: 'unpublish_post' });
    expect((await h.services.context.repo.getReport(two.id))?.status).toBe('resolved');
    const after = await h.services.context.repo.getPost(post.id);
    expect(after).toMatchObject({ status: 'draft', publishedRevisionId: null });
    const notices = await h.services.notifications.list(alice);
    expect(notices.items.map((n) => n.kind)).toContain('post_unpublished_by_admin');
    expect(
      await reasonOf(h.services.moderation.resolveReport(root, one.id, { action: 'dismiss' })),
    ).toBe('report_closed');
    const { reports } = await h.services.moderation.listReports(root, { status: 'resolved' });
    expect(reports.map((r) => r.postState)).toEqual(['unpublished', 'unpublished']);
  });

  it('keeps an active admin when a suspension from a report races another suspension', async () => {
    const second = h.addUser('second', 'admin');
    const { blog } = await blogOf(second, 'second');
    const post = await publishPost(second, blog.id, 'hello');
    const report = await h.services.moderation.report(bob, {
      target: { type: 'post', postId: post.id },
      reason: 'abuse',
    });
    const results = await Promise.allSettled([
      h.services.moderation.resolveReport(root, report.id, { action: 'suspend_user' }),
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

  it('suspends the reported user and blocks a reported server', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const post = await publishPost(alice, blog.id, 'hello');
    const report = await h.services.moderation.report(bob, {
      target: { type: 'post', postId: post.id },
      reason: 'abuse',
    });
    expect(
      await reasonOf(
        h.services.moderation.resolveReport(root, report.id, { action: 'block_domain' }),
      ),
    ).toBe('no_target_host');
    await h.services.moderation.resolveReport(root, report.id, { action: 'suspend_user' });
    expect((await h.services.context.repo.getUser('alice'))?.status).toBe('suspended');

    const carol = await remoteActor('carol', 'bad.example');
    const remote = await h.services.moderation.report(bob, {
      target: { type: 'remote_actor', remoteActorId: carol.id },
      reason: 'spam',
    });
    await h.services.moderation.resolveReport(root, remote.id, { action: 'block_domain' });
    expect((await h.services.moderation.listDomainBlocks(root)).map((b) => b.domain)).toEqual([
      'bad.example',
    ]);
    const { reports } = await h.services.moderation.listReports(root);
    expect(reports.find((r) => r.id === remote.id)?.domainBlocked).toBe(true);
  });
});

describe('domain blocks', () => {
  it('suspends a server once, never this instance, and removes local follows of it', async () => {
    const carol = await remoteActor('carol', 'a.bad.example:8443');
    await h.services.context.repo.insertFollow({
      followerUserId: 'alice',
      localBlogId: null,
      remoteActorId: carol.id,
      status: 'accepted',
    });
    await inboxItem('alice', carol, 1);
    const origin = { origin: 'https://blog.example' };
    const result = await h.services.moderation.blockDomain(
      root,
      { domain: 'BAD.example', reason: 'spam wave' },
      origin,
    );
    expect(result).toMatchObject({ removedFollows: 1, block: { domain: 'bad.example' } });
    expect(await h.services.follows.listFollowing(alice)).toEqual([]);
    expect(await h.services.follows.timeline(alice)).toEqual([]);
    expect(await reasonOf(h.services.moderation.blockDomain(root, { domain: 'bad.example' }))).toBe(
      'already_blocked',
    );
    expect(
      await reasonOf(h.services.moderation.blockDomain(root, { domain: 'example' }, origin)),
    ).toBe('invalid_domain');
    expect(
      await reasonOf(h.services.moderation.blockDomain(root, { domain: 'blog.example' }, origin)),
    ).toBe('own_domain');
    await h.services.moderation.unblockDomain(root, result.block.id);
    expect(await h.services.moderation.listDomainBlocks(root)).toEqual([]);
  });
});

describe('account deletion', () => {
  it('drops the blocks, anonymizes the reports filed and closes reports about the deleted blog', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const post = await publishPost(alice, blog.id, 'hello');
    const carol = await remoteActor('carol');
    await h.services.moderation.block(alice, { target: 'spam.example' });
    const filed = await h.services.moderation.report(alice, {
      target: { type: 'remote_actor', remoteActorId: carol.id },
      reason: 'other',
      comment: 'my private note',
    });
    const about = await h.services.moderation.report(bob, {
      target: { type: 'post', postId: post.id },
      reason: 'spam',
      comment: 'ads',
    });

    await h.services.accounts.deleteAccount(alice, { confirmation: 'alice' });

    const sqlite = h.database.sqlite;
    expect(sqlite.prepare('SELECT count(*) AS n FROM user_blocks').get()).toEqual({ n: 0 });
    // The report alice filed stays for the admins, without her or her words.
    expect(
      sqlite
        .prepare('SELECT reporter_user_id, comment, status FROM reports WHERE id = ?')
        .get(filed.id),
    ).toEqual({ reporter_user_id: null, comment: null, status: 'open' });
    // The report about her deleted post is closed and forgets the deleted content.
    const closed = await h.services.context.repo.getReport(about.id);
    expect(closed).toMatchObject({
      status: 'resolved',
      resolutionAction: 'none',
      snapshot: null,
      blogId: null,
      targetUserId: null,
      reporterUserId: 'bob',
      comment: 'ads',
    });
    const { reports } = await h.services.moderation.listReports(root, { status: 'resolved' });
    expect(reports.map((r) => [r.id, r.postState, r.targetUser])).toEqual([
      [about.id, 'deleted', null],
    ]);
  });
});

describe('HTTP', () => {
  it('requires a same-origin web session for blocks and reports', async () => {
    const { request } = createTestApp(h);
    const carol = await remoteActor('carol');
    const body = JSON.stringify({
      target: { type: 'remote_actor', remoteActorId: carol.id },
      reason: 'spam',
    });
    expect((await request('/api/moderation/reports', { method: 'POST', body })).status).toBe(401);
    expect(
      (await request('/api/moderation/reports', { method: 'POST', body, user: 'bob', agent: 'x' }))
        .status,
    ).toBe(403);
    const cross = await request('/api/moderation/reports', {
      method: 'POST',
      body,
      user: 'bob',
      headers: { origin: 'https://evil.example' },
    });
    expect(cross.status).toBe(403);
    const fetchSite = await request('/api/moderation/blocks', {
      method: 'POST',
      body: JSON.stringify({ target: 'spam.example' }),
      user: 'bob',
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(fetchSite.status).toBe(403);
    const ok = await request('/api/moderation/reports', {
      method: 'POST',
      body,
      user: 'bob',
      headers: { origin: 'http://localhost', 'sec-fetch-site': 'same-origin' },
    });
    expect(ok.status).toBe(201);
    const again = await request('/api/moderation/reports', { method: 'POST', body, user: 'bob' });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { report: { created: boolean } }).report.created).toBe(false);
    const invalid = await request('/api/moderation/reports', {
      method: 'POST',
      body: JSON.stringify({ target: { type: 'post', postId: 'x' }, reason: 'nope' }),
      user: 'bob',
    });
    expect(invalid.status).toBe(400);
  });

  it('keeps the admin endpoints to admins', async () => {
    const { request } = createTestApp(h);
    expect((await request('/api/admin/moderation/reports', { user: 'bob' })).status).toBe(403);
    const list = await request('/api/admin/moderation/reports?status=open', { user: 'root' });
    expect(list.status).toBe(200);
    const created = await request('/api/admin/moderation/domain-blocks', {
      method: 'POST',
      body: JSON.stringify({ domain: 'spam.example', reason: 'test' }),
      user: 'root',
    });
    expect(created.status).toBe(201);
    const { block } = (await created.json()) as { block: { id: string } };
    expect(
      (
        await request(`/api/admin/moderation/domain-blocks/${block.id}`, {
          method: 'DELETE',
          user: 'bob',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(`/api/admin/moderation/domain-blocks/${block.id}`, {
          method: 'DELETE',
          user: 'root',
        })
      ).status,
    ).toBe(204);
  });
});
