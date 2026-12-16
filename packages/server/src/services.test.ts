import { DomainError, type Principal } from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createHarness, type Harness } from './testing.ts';

let h: Harness;
let alice: Principal;

beforeEach(() => {
  h = createHarness();
  alice = h.addUser('alice');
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

async function aliceBlog() {
  return h.services.blogs.createUserBlog(alice, {
    handle: 'alice',
    displayName: 'Alice',
    title: "Alice's blog",
  });
}

async function draft(principal = alice, blogId?: string) {
  const id = blogId ?? (await aliceBlog()).blog.id;
  return h.services.posts.createDraft(principal, {
    blogId: id,
    slug: 'hello',
    title: 'Hello',
    bodyMd: 'line one\nline two\n',
  });
}

async function publish(postId: string, revisionId: string, principal = alice) {
  await h.services.posts.requestReview(principal, postId, { revisionId });
  const approved = await h.services.posts.approve(principal, postId, { revisionId });
  h.clock.advanceMinutes(10);
  await h.services.posts.executeFederate({ postId });
  return approved.publish!;
}

describe('BlogService', () => {
  it('creates one personal blog per user and rejects taken handles', async () => {
    const { blog, actor } = await aliceBlog();
    expect(actor).toMatchObject({ kind: 'user', handle: 'alice', userId: 'alice' });
    await expectDomainError(aliceBlog(), 'conflict', 'blog_exists');
    const bob = h.addUser('bob');
    await expectDomainError(
      h.services.blogs.createUserBlog(bob, { handle: 'ALICE', displayName: 'B', title: 'B' }),
      'conflict',
      'handle_taken',
    );
    expect((await h.services.blogs.getBlogByHandle('alice')).blog.id).toBe(blog.id);
  });

  it('lists own and org blogs with roles', async () => {
    await aliceBlog();
    await h.services.blogs.createOrgBlog(alice, {
      handle: 'team',
      displayName: 'Team',
      title: 'T',
    });
    const mine = await h.services.blogs.listMyBlogs(alice);
    expect(
      mine
        .map((b) => [b.actor.handle, b.role])
        .toSorted((a, b) => a.join().localeCompare(b.join())),
    ).toEqual([
      ['alice', 'owner'],
      ['team', 'owner'],
    ]);
  });
});

describe('PostService drafts', () => {
  it('creates a draft with revision 1 as head', async () => {
    const { post, revision } = await draft();
    expect(post.status).toBe('draft');
    expect(post.headRevisionId).toBe(revision.id);
    expect(revision).toMatchObject({ number: 1, authorKind: 'human', authorUserId: 'alice' });
  });

  it('rejects updates against a stale base revision (optimistic lock)', async () => {
    const { post, revision: r1 } = await draft();
    const r2 = await h.services.posts.updateDraft(alice, post.id, {
      baseRevisionId: r1.id,
      bodyMd: 'v2',
    });
    expect(r2.created).toBe(true);
    expect(r2.revision).toMatchObject({ number: 2, parentId: r1.id });

    const error = await expectDomainError(
      h.services.posts.updateDraft(alice, post.id, { baseRevisionId: r1.id, bodyMd: 'v3' }),
      'conflict',
      'stale_base',
    );
    expect(error.details?.headRevisionId).toBe(r2.revision.id);
    expect((await h.services.revisions.listAll(alice, post.id)).length).toBe(2);
  });

  it('does not create a revision when content is unchanged', async () => {
    const { post, revision } = await draft();
    const result = await h.services.posts.updateDraft(alice, post.id, {
      baseRevisionId: revision.id,
      title: 'Hello',
    });
    expect(result.created).toBe(false);
    expect(result.revision.id).toBe(revision.id);
  });

  it('records agent authorship', async () => {
    const { post, revision } = await draft();
    const result = await h.services.posts.updateDraft(h.agent('alice', 'claude'), post.id, {
      baseRevisionId: revision.id,
      bodyMd: 'from agent',
    });
    expect(result.revision).toMatchObject({ authorKind: 'agent', agentClientId: 'claude' });
  });
});

describe('approval and publishing', () => {
  it('requires a web session to approve', async () => {
    const { post, revision } = await draft();
    await h.services.posts.requestReview(h.agent('alice'), post.id, { revisionId: revision.id });
    await expectDomainError(
      h.services.posts.approve(h.agent('alice'), post.id, { revisionId: revision.id }),
      'forbidden',
      'session_required',
    );
  });

  const inMinutes = (minutes: number) => new Date(h.clock.now().getTime() + minutes * 60_000);
  const federatedRevisions = () => {
    const ids: string[] = [];
    h.hooks.on('post:federate', ({ revision }) => {
      ids.push(revision.id);
    });
    return ids;
  };
  const federateJobs = () => h.jobs.sent.filter((s) => s.message.type === 'post.federate');

  it('publishes on the site at approval and delivers after the grace period via the queue', async () => {
    const published: string[] = [];
    h.hooks.on('post:afterPublish', ({ revision }) => {
      published.push(revision.id);
    });
    const federated = federatedRevisions();
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, {
      revisionId: revision.id,
      changeNote: 'first',
      changeKind: 'major',
    });
    const approved = await h.services.posts.approve(alice, post.id, { revisionId: revision.id });
    expect(approved.dispatch).toBe('immediate');
    expect(approved.publish?.status).toBe('published');
    expect(approved.post).toMatchObject({
      status: 'published',
      publishedRevisionId: revision.id,
      federationState: 'pending',
    });
    expect(approved.post.federationDueAt?.getTime()).toBe(inMinutes(10).getTime());
    if (approved.publish?.status === 'published') {
      expect(approved.publish.revision.html).toBe('<article>line one\nline two\n</article>');
      expect(approved.publish.revision).toMatchObject({ changeNote: 'first', changeKind: 'major' });
    }
    expect(published).toEqual([revision.id]);
    expect(federated).toEqual([]);
    expect(h.jobs.sent).toEqual([
      { message: { type: 'post.federate', postId: post.id }, delaySeconds: 600 },
    ]);
    // The page is public right away; feeds are delivery and wait.
    expect((await h.services.public.getPost('alice', 'hello')).title).toBe('Hello');
    expect(await h.services.public.instanceFeed('https://x', 'rss')).not.toContain('<item>');
    expect(await h.services.public.blogFeed('https://x', 'alice', 'atom')).not.toContain('<entry>');

    expect(await h.services.posts.executeFederate({ postId: post.id })).toEqual({
      status: 'not_due',
      remainingSeconds: 600,
    });
    h.clock.advanceMinutes(10);
    const outcome = await h.services.posts.executeFederate({ postId: post.id });
    expect(outcome.status).toBe('delivered');
    expect(federated).toEqual([revision.id]);
    expect(await h.services.public.instanceFeed('https://x', 'rss')).toContain('<item>');
    // idempotent: a duplicate delivery is skipped
    expect(await h.services.posts.executeFederate({ postId: post.id })).toEqual({
      status: 'skipped',
      reason: 'not_pending',
    });
    expect(federated).toEqual([revision.id]);

    const actions = h.database.sqlite
      .prepare('SELECT action FROM audit_log ORDER BY created_at, rowid')
      .all() as Array<{ action: string }>;
    expect(actions.map((a) => a.action)).toEqual([
      'blog.create',
      'post.create_draft',
      'post.request_review',
      'post.approve',
      'post.publish',
      'post.federate',
    ]);
  });

  it('delivers edits made during the grace period once, as the latest revision', async () => {
    const updates: Array<[string, string]> = [];
    h.hooks.on('post:afterUpdate', ({ revision, previousRevisionId }) => {
      updates.push([previousRevisionId, revision.id]);
    });
    const federated = federatedRevisions();
    const { post, revision: r1 } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: r1.id });
    await h.services.posts.approve(alice, post.id, { revisionId: r1.id });
    h.clock.advanceMinutes(3);
    const r2 = await h.services.posts.updateDraft(alice, post.id, {
      baseRevisionId: r1.id,
      bodyMd: 'fixed a typo\n',
    });
    await h.services.posts.requestReview(alice, post.id, { revisionId: r2.revision.id });
    const second = await h.services.posts.approve(alice, post.id, { revisionId: r2.revision.id });
    expect(second.post).toMatchObject({
      status: 'published',
      publishedRevisionId: r2.revision.id,
      federationState: 'pending',
    });
    // The delivery keeps its time; the site already shows r2.
    expect(second.post.federationDueAt?.getTime()).toBe(inMinutes(7).getTime());
    expect(updates).toEqual([[r1.id, r2.revision.id]]);
    expect(federateJobs()).toHaveLength(1);

    h.clock.advanceMinutes(7);
    expect((await h.services.posts.executeFederate({ postId: post.id })).status).toBe('delivered');
    expect(federated).toEqual([r2.revision.id]);
  });

  it('delivers right away when the grace period is 0', async () => {
    const admin = h.addUser('admin', 'admin');
    await h.services.settings.updateInstanceGeneral(admin, { publishGraceMinutes: 0 });
    const federated = federatedRevisions();
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    const approved = await h.services.posts.approve(alice, post.id, { revisionId: revision.id });
    expect(approved.post).toMatchObject({ status: 'published', federationState: 'delivered' });
    expect(federated).toEqual([revision.id]);
    expect(h.jobs.sent).toEqual([]);
  });

  it('publishes at publishAt and delivers the grace period after it', async () => {
    const federated = federatedRevisions();
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    const at = inMinutes(60);
    const approved = await h.services.posts.approve(alice, post.id, {
      revisionId: revision.id,
      publishAt: at,
    });
    expect(approved.dispatch).toBe('queue');
    expect(approved.post).toMatchObject({ status: 'scheduled', federationState: null });
    expect(approved.post.scheduledAt?.toISOString()).toBe(at.toISOString());
    expect(approved.post.federationDueAt?.getTime()).toBe(at.getTime() + 10 * 60_000);
    expect(h.jobs.sent).toEqual([
      {
        message: { type: 'post.publish', postId: post.id, revisionId: revision.id },
        delaySeconds: 3600,
      },
    ]);
    expect(
      await h.services.posts.executePublish({ postId: post.id, revisionId: revision.id }),
    ).toEqual({ status: 'not_due', remainingSeconds: 3600 });

    h.clock.advanceMinutes(60);
    const outcome = await h.services.posts.executePublish({
      postId: post.id,
      revisionId: revision.id,
    });
    expect(outcome.status).toBe('published');
    if (outcome.status !== 'published') return;
    expect(outcome.post).toMatchObject({ status: 'published', federationState: 'pending' });
    expect(federateJobs().map((j) => j.delaySeconds)).toEqual([600]);
    expect(
      await h.services.posts.executePublish({ postId: post.id, revisionId: revision.id }),
    ).toEqual({ status: 'skipped', reason: 'not_scheduled' });
    h.clock.advanceMinutes(10);
    await h.services.posts.executeFederate({ postId: post.id });
    expect(federated).toEqual([revision.id]);
  });

  it('invalidates the approval when the head changes', async () => {
    const { post, revision: r1 } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: r1.id });
    await h.services.posts.approve(alice, post.id, { revisionId: r1.id, publishAt: inMinutes(60) });

    const r2 = await h.services.posts.updateDraft(alice, post.id, {
      baseRevisionId: r1.id,
      bodyMd: 'changed after approval',
    });
    expect(r2.post.status).toBe('draft');
    expect(r2.post.scheduledAt).toBeNull();
    expect(await h.services.context.repo.findActiveApproval(r1.id)).toBeNull();

    h.clock.advanceMinutes(60);
    expect(await h.services.posts.executePublish({ postId: post.id, revisionId: r1.id })).toEqual({
      status: 'skipped',
      reason: 'not_scheduled',
    });

    // approving the old revision is rejected even after a new review request
    await h.services.posts.requestReview(alice, post.id, { revisionId: r2.revision.id });
    await expectDomainError(
      h.services.posts.approve(alice, post.id, { revisionId: r1.id }),
      'conflict',
      'approval_stale',
    );
    expect(await h.services.posts.getPost(null, post.id, 'published').catch(() => null)).toBeNull();
  });

  it('skips a queued job whose approval was invalidated even if status is scheduled', async () => {
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    await h.services.posts.approve(alice, post.id, {
      revisionId: revision.id,
      publishAt: inMinutes(60),
    });
    await h.services.context.repo.invalidateApprovals(post.id, h.clock.now());
    h.clock.advanceMinutes(60);
    expect(
      await h.services.posts.executePublish({ postId: post.id, revisionId: revision.id }),
    ).toEqual({ status: 'skipped', reason: 'approval_missing' });
  });

  it('keeps the published version visible while a new revision goes through review', async () => {
    const updates: Array<[string, string]> = [];
    h.hooks.on('post:afterUpdate', ({ revision, previousRevisionId }) => {
      updates.push([previousRevisionId, revision.id]);
    });
    const { post, revision: r1 } = await draft();
    await publish(post.id, r1.id);

    const r2 = await h.services.posts.updateDraft(alice, post.id, {
      baseRevisionId: r1.id,
      bodyMd: 'line one\nline 2\n',
    });
    expect(r2.post.status).toBe('draft');
    expect(r2.post.publishedRevisionId).toBe(r1.id);
    expect((await h.services.posts.getPost(null, post.id, 'published')).revision.id).toBe(r1.id);

    await publish(post.id, r2.revision.id);
    expect((await h.services.posts.getPost(null, post.id, 'published')).revision.id).toBe(
      r2.revision.id,
    );
    expect(updates).toEqual([[r1.id, r2.revision.id]]);
  });

  it('publishes and delivers inline in immediate mode', async () => {
    h.database.close();
    h = createHarness({ publishMode: 'immediate' });
    alice = h.addUser('alice');
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    const result = await h.services.posts.approve(alice, post.id, {
      revisionId: revision.id,
      publishAt: inMinutes(60),
    });
    expect(result.dispatch).toBe('immediate');
    expect(result.publish?.status).toBe('published');
    expect(result.post).toMatchObject({ status: 'published', federationState: 'delivered' });
    expect(h.jobs.sent).toEqual([]);
  });

  it('retries through the queue when a gate vetoes the publish at approval', async () => {
    let allow = false;
    h.hooks.gate('post:beforePublish', () =>
      allow ? undefined : { allow: false, reason: 'wait' },
    );
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    const approved = await h.services.posts.approve(alice, post.id, { revisionId: revision.id });
    expect(approved.publish).toEqual({ status: 'blocked', reason: 'wait' });
    expect(approved.post.status).toBe('scheduled');
    expect(h.jobs.sent).toEqual([
      {
        message: { type: 'post.publish', postId: post.id, revisionId: revision.id },
        delaySeconds: 300,
      },
    ]);
    allow = true;
    h.clock.advanceMinutes(5);
    const outcome = await h.services.posts.executePublish({
      postId: post.id,
      revisionId: revision.id,
    });
    expect(outcome.status).toBe('published');
    // The grace period of the delivery counts from the approval.
    expect(federateJobs().map((j) => j.delaySeconds)).toEqual([300]);
  });

  it('cancels a scheduled publish back to draft', async () => {
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    await h.services.posts.approve(alice, post.id, {
      revisionId: revision.id,
      publishAt: inMinutes(30),
    });
    const cancelled = await h.services.posts.cancelSchedule(alice, post.id);
    expect(cancelled).toMatchObject({ status: 'draft', scheduledAt: null, federationDueAt: null });
    h.clock.advanceMinutes(30);
    expect(
      (await h.services.posts.executePublish({ postId: post.id, revisionId: revision.id })).status,
    ).toBe('skipped');
  });

  it('delivers a pending post now, once, and only for approvers in a web session', async () => {
    const federated = federatedRevisions();
    const { post, revision } = await draft();
    await expectDomainError(h.services.posts.deliverNow(alice, post.id), 'invalid_state');
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    await expectDomainError(h.services.posts.deliverNow(alice, post.id), 'invalid_state');
    await h.services.posts.approve(alice, post.id, { revisionId: revision.id });

    // MCP / agent tokens never reach this, even for the user who could approve.
    await expectDomainError(
      h.services.posts.deliverNow(h.agent('alice'), post.id),
      'forbidden',
      'session_required',
    );
    const mallory = h.addUser('mallory');
    await expectDomainError(h.services.posts.deliverNow(mallory, post.id), 'forbidden');

    const result = await h.services.posts.deliverNow(alice, post.id);
    expect(result.post).toMatchObject({
      status: 'published',
      publishedRevisionId: revision.id,
      federationState: 'delivered',
    });
    expect(federated).toEqual([revision.id]);

    // The delayed job queued at approval arrives later and must not deliver again.
    h.clock.advanceMinutes(10);
    expect(await h.services.posts.executeFederate({ postId: post.id })).toEqual({
      status: 'skipped',
      reason: 'not_pending',
    });
    await expectDomainError(
      h.services.posts.deliverNow(alice, post.id),
      'invalid_state',
      'already_delivered',
    );
    expect(federated).toEqual([revision.id]);

    const actions = h.database.sqlite
      .prepare('SELECT action, actor_user_id FROM audit_log ORDER BY created_at, rowid')
      .all() as Array<{ action: string; actor_user_id: string | null }>;
    expect(actions.map((a) => a.action).slice(-2)).toEqual(['post.federate', 'post.deliver_now']);
    expect(actions.at(-1)?.actor_user_id).toBe('alice');
  });

  it('publishes a scheduled post on the site and delivers it now', async () => {
    const federated = federatedRevisions();
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    await h.services.posts.approve(alice, post.id, {
      revisionId: revision.id,
      publishAt: inMinutes(120),
    });
    const result = await h.services.posts.deliverNow(alice, post.id);
    expect(result.post).toMatchObject({
      status: 'published',
      publishedRevisionId: revision.id,
      scheduledAt: null,
      federationState: 'delivered',
    });
    expect(result.revision.html).toBe('<article>line one\nline two\n</article>');
    expect(federated).toEqual([revision.id]);
    h.clock.advanceMinutes(120);
    expect(
      await h.services.posts.executePublish({ postId: post.id, revisionId: revision.id }),
    ).toEqual({ status: 'skipped', reason: 'not_scheduled' });
  });

  it('refuses deliver now to members who cannot approve', async () => {
    const { blog } = await h.services.blogs.createOrgBlog(alice, {
      handle: 'team',
      displayName: 'Team',
      title: 'Team blog',
    });
    const author = h.addUser('author');
    await h.services.blogs.addOrgMember(alice, blog.id, { userId: 'author', role: 'author' });
    const { post, revision } = await h.services.posts.createDraft(author, {
      blogId: blog.id,
      title: 'By author',
      bodyMd: 'text',
    });
    await h.services.posts.requestReview(author, post.id, { revisionId: revision.id });
    await h.services.posts.approve(alice, post.id, { revisionId: revision.id });
    await expectDomainError(h.services.posts.deliverNow(author, post.id), 'forbidden');
    await expectDomainError(h.services.posts.withholdDelivery(author, post.id), 'forbidden');
    expect((await h.services.posts.deliverNow(alice, post.id)).post.federationState).toBe(
      'delivered',
    );
  });

  it('refuses to publish a scheduled post now once the approval is no longer valid', async () => {
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    await h.services.posts.approve(alice, post.id, {
      revisionId: revision.id,
      publishAt: inMinutes(60),
    });
    await h.services.context.repo.invalidateApprovals(post.id, h.clock.now());
    await expectDomainError(
      h.services.posts.deliverNow(alice, post.id),
      'conflict',
      'approval_stale',
    );
    expect((await h.services.posts.getPost(alice, post.id)).post.status).toBe('scheduled');
  });

  it('keeps the post scheduled when a gate blocks deliver now', async () => {
    h.hooks.gate('post:beforePublish', () => ({ allow: false, reason: 'not yet' }));
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    await h.services.posts.approve(alice, post.id, {
      revisionId: revision.id,
      publishAt: inMinutes(60),
    });
    await expectDomainError(
      h.services.posts.deliverNow(alice, post.id),
      'invalid_state',
      'publish_blocked',
    );
    expect((await h.services.posts.getPost(alice, post.id)).post.status).toBe('scheduled');
  });

  it('withholds a pending delivery, keeps the site, and resumes it on deliver now', async () => {
    const federated = federatedRevisions();
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    await h.services.posts.approve(alice, post.id, { revisionId: revision.id });
    await expectDomainError(
      h.services.posts.withholdDelivery(h.agent('alice'), post.id),
      'forbidden',
      'session_required',
    );
    const withheld = await h.services.posts.withholdDelivery(alice, post.id);
    expect(withheld).toMatchObject({ status: 'published', federationState: 'withheld' });
    await expectDomainError(
      h.services.posts.withholdDelivery(alice, post.id),
      'invalid_state',
      'already_withheld',
    );

    h.clock.advanceMinutes(10);
    expect(await h.services.posts.executeFederate({ postId: post.id })).toEqual({
      status: 'skipped',
      reason: 'withheld',
    });
    expect(federated).toEqual([]);
    expect((await h.services.public.getPost('alice', 'hello')).title).toBe('Hello');
    expect(await h.services.public.instanceFeed('https://x', 'rss')).not.toContain('<item>');

    const resumed = await h.services.posts.deliverNow(alice, post.id);
    expect(resumed.post.federationState).toBe('delivered');
    expect(federated).toEqual([revision.id]);
    expect(await h.services.public.instanceFeed('https://x', 'rss')).toContain('<item>');
  });

  it('unpublishes before delivery without retracting anything from other servers', async () => {
    const deleted: Array<[string, boolean]> = [];
    h.hooks.on('post:afterDelete', ({ reason, delivered }) => {
      deleted.push([reason, delivered]);
    });
    const federated = federatedRevisions();
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    await h.services.posts.approve(alice, post.id, { revisionId: revision.id });
    const unpublished = await h.services.posts.unpublish(alice, post.id);
    expect(unpublished).toMatchObject({
      status: 'draft',
      publishedRevisionId: null,
      federationState: null,
      federationDueAt: null,
    });
    h.clock.advanceMinutes(10);
    expect(await h.services.posts.executeFederate({ postId: post.id })).toEqual({
      status: 'skipped',
      reason: 'not_published',
    });
    expect(federated).toEqual([]);

    // Published again it waits for a new grace period, then the delivered copy is retracted.
    await publish(post.id, revision.id);
    expect(federated).toEqual([revision.id]);
    await h.services.posts.unpublish(alice, post.id);
    expect(deleted).toEqual([
      ['unpublished', false],
      ['unpublished', true],
    ]);
  });

  it('validates the instance grace period range', async () => {
    const admin = h.addUser('admin', 'admin');
    expect(
      await h.services.settings.updateInstanceGeneral(admin, { publishGraceMinutes: 0 }),
    ).toMatchObject({ publishGraceMinutes: 0 });
    expect(
      await h.services.settings.updateInstanceGeneral(admin, { publishGraceMinutes: 10080 }),
    ).toMatchObject({ publishGraceMinutes: 10080 });
    for (const bad of [-1, 10081, 1.5]) {
      await expectDomainError(
        h.services.settings.updateInstanceGeneral(admin, { publishGraceMinutes: bad }),
        'validation',
      );
    }
    expect((await h.services.settings.getInstanceGeneral()).publishGraceMinutes).toBe(10080);
  });

  it('honours the instance grace period and later publishAt', async () => {
    const admin = h.addUser('admin', 'admin');
    await h.services.settings.updateInstanceGeneral(admin, { publishGraceMinutes: 30 });
    const { post, revision } = await draft();
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    const later = new Date(h.clock.now().getTime() + 24 * 3600_000);
    const { post: scheduled } = await h.services.posts.approve(alice, post.id, {
      revisionId: revision.id,
      publishAt: later,
    });
    expect(scheduled.scheduledAt?.toISOString()).toBe(later.toISOString());
    expect(scheduled.federationDueAt?.getTime()).toBe(later.getTime() + 30 * 60_000);
    // queue delay is capped at 12h; the consumer re-enqueues the rest
    expect(h.jobs.sent[0]?.delaySeconds).toBe(12 * 3600);
  });

  it('unpublishes and deletes with afterDelete hooks', async () => {
    const deleted: string[] = [];
    h.hooks.on('post:afterDelete', ({ reason }) => {
      deleted.push(reason);
    });
    const { post, revision } = await draft();
    await publish(post.id, revision.id);
    const unpublished = await h.services.posts.unpublish(alice, post.id);
    expect(unpublished).toMatchObject({ publishedRevisionId: null, status: 'draft' });
    expect((await publish(post.id, revision.id)).status).toBe('published');
    await h.services.posts.deletePost(alice, post.id);
    await expectDomainError(h.services.posts.getPost(alice, post.id), 'not_found');
    expect(deleted).toEqual(['unpublished', 'deleted']);
    expect(await h.services.public.instanceFeed('https://x', 'rss')).not.toContain('<item>');
  });
});

describe('permissions', () => {
  it('hides drafts from other users and blocks their writes', async () => {
    const { post, revision } = await draft();
    const mallory = h.addUser('mallory');
    await expectDomainError(h.services.posts.getPost(mallory, post.id), 'not_found');
    await expectDomainError(
      h.services.posts.updateDraft(mallory, post.id, { baseRevisionId: revision.id, bodyMd: 'x' }),
      'forbidden',
    );
    await expectDomainError(
      h.services.posts.listPosts(mallory, post.blogId, { visibility: 'drafts' }),
      'forbidden',
    );
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    await expectDomainError(
      h.services.posts.approve(mallory, post.id, { revisionId: revision.id }),
      'forbidden',
    );
  });

  it('applies org roles: authors write their own posts, editors approve', async () => {
    const { blog } = await h.services.blogs.createOrgBlog(alice, {
      handle: 'team',
      displayName: 'Team',
      title: 'Team blog',
    });
    const author = h.addUser('author');
    const editor = h.addUser('editor');
    const other = h.addUser('other-author');
    await h.services.blogs.addOrgMember(alice, blog.id, { userId: 'author', role: 'author' });
    await h.services.blogs.addOrgMember(alice, blog.id, { userId: 'editor', role: 'editor' });
    await h.services.blogs.addOrgMember(alice, blog.id, { userId: 'other-author', role: 'author' });

    const { post, revision } = await h.services.posts.createDraft(author, {
      blogId: blog.id,
      title: 'By author',
      bodyMd: 'text',
    });
    expect(post.ownerActorId).toBe(blog.actorId);
    expect(post.authorUserId).toBe('author');

    await expectDomainError(
      h.services.posts.updateDraft(other, post.id, { baseRevisionId: revision.id, bodyMd: 'x' }),
      'forbidden',
    );
    await h.services.posts.requestReview(author, post.id, { revisionId: revision.id });
    await expectDomainError(
      h.services.posts.approve(author, post.id, { revisionId: revision.id }),
      'forbidden',
    );
    const approved = await h.services.posts.approve(editor, post.id, { revisionId: revision.id });
    expect(approved.post).toMatchObject({ status: 'published', federationState: 'pending' });
    await expectDomainError(
      h.services.blogs.addOrgMember(editor, blog.id, { userId: 'author', role: 'admin' }),
      'forbidden',
    );
  });
});

describe('revision display', () => {
  async function publishedTwice() {
    const { post, revision: r1 } = await draft();
    await publish(post.id, r1.id);
    const r2 = await h.services.posts.updateDraft(h.agent('alice', 'claude'), post.id, {
      baseRevisionId: r1.id,
      bodyMd: 'line one\nline 2\n',
    });
    await h.services.posts.requestReview(alice, post.id, {
      revisionId: r2.revision.id,
      changeNote: 'fix typo',
      changeKind: 'minor',
    });
    await h.services.posts.approve(alice, post.id, { revisionId: r2.revision.id });
    h.clock.advanceMinutes(10);
    await h.services.posts.executePublish({ postId: post.id, revisionId: r2.revision.id });
    return post;
  }

  it('rejects blog and post levels above the instance cap', async () => {
    const admin = h.addUser('admin', 'admin');
    const { blog } = await aliceBlog();
    await h.services.settings.updateInstanceRevisionDisplay(admin, { cap: 'history' });
    await expectDomainError(
      h.services.settings.updateBlogRevisionDisplay(alice, blog.id, { level: 'diff' }),
      'validation',
      'exceeds_cap',
    );
    const ok = await h.services.settings.updateBlogRevisionDisplay(alice, blog.id, {
      level: 'history',
    });
    expect(ok.allowedLevels).toEqual(['off', 'updated', 'history']);
    await expectDomainError(
      h.services.settings.updateInstanceRevisionDisplay(admin, { default: 'diff' }),
      'validation',
      'exceeds_cap',
    );
    await expectDomainError(
      h.services.settings.updateInstanceRevisionDisplay(alice, { cap: 'diff' }),
      'forbidden',
    );
  });

  it('lists published versions only, with editor and AI involvement', async () => {
    const admin = h.addUser('admin', 'admin');
    await h.services.settings.updateInstanceRevisionDisplay(admin, { default: 'diff' });
    const post = await publishedTwice();
    const history = await h.services.revisions.history(null, post.id);
    expect(history.display.level).toBe('diff');
    expect(history.versions.map((v) => [v.version, v.changeNote, v.aiInvolved])).toEqual([
      [1, null, false],
      [2, 'fix typo', true],
    ]);
    expect(history.versions[0]?.editor).toEqual({ kind: 'human', name: 'Alice', handle: 'alice' });
    expect(history.versions[1]?.editor).toEqual({ kind: 'agent', clientId: 'claude' });

    const diff = await h.services.revisions.diff(null, post.id, { from: 1, to: 2 });
    expect(diff.body.filter((c) => c.added).map((c) => c.value)).toEqual(['line 2\n']);
    expect(diff.body.filter((c) => c.removed).map((c) => c.value)).toEqual(['line two\n']);
    const chars = await h.services.revisions.diff(null, post.id, { from: 1, to: 2, mode: 'char' });
    expect(chars.body.some((c) => c.added && c.value === '2')).toBe(true);
    await expectDomainError(
      h.services.revisions.diff(null, post.id, { from: 1, to: 3 }),
      'not_found',
    );
  });

  it('hides editor and AI involvement when the blog turns them off', async () => {
    const admin = h.addUser('admin', 'admin');
    await h.services.settings.updateInstanceRevisionDisplay(admin, { default: 'history' });
    const post = await publishedTwice();
    await h.services.settings.updateBlogRevisionDisplay(alice, post.blogId, {
      showEditor: false,
      showAiInvolvement: false,
    });
    const { versions } = await h.services.revisions.history(null, post.id);
    expect(versions[1]).not.toHaveProperty('editor');
    expect(versions[1]).not.toHaveProperty('aiInvolved');
  });

  it('clamps stored values when the admin lowers the cap afterwards', async () => {
    const admin = h.addUser('admin', 'admin');
    const post = await publishedTwice();
    await h.services.settings.updateBlogRevisionDisplay(alice, post.blogId, { level: 'diff' });
    await h.services.settings.updateInstanceRevisionDisplay(admin, { cap: 'history' });

    const history = await h.services.revisions.history(null, post.id);
    expect(history.display).toMatchObject({ level: 'history', clampedByCap: true, source: 'blog' });
    await expectDomainError(
      h.services.revisions.diff(null, post.id, { from: 1, to: 2 }),
      'forbidden',
      'revision_display_disabled',
    );
    // blog members can still preview
    expect((await h.services.revisions.diff(alice, post.id, { from: 1, to: 2 })).from.version).toBe(
      1,
    );

    const page = await h.services.public.getPost('alice', 'hello');
    expect(page.revisionDisplay).toMatchObject({
      level: 'history',
      clampedByCap: true,
      diffAvailable: false,
    });
    expect(page.revisionDisplay.history).toHaveLength(2);

    await h.services.settings.updatePostRevisionDisplay(alice, post.id, 'off');
    const off = await h.services.public.getPost('alice', 'hello');
    expect(off.revisionDisplay).toEqual({
      level: 'off',
      clampedByCap: false,
      diffAvailable: false,
    });
    await expectDomainError(h.services.revisions.history(null, post.id), 'forbidden');
  });
});

describe('assets', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

  async function ticket(size = png.byteLength) {
    const { blog } = await aliceBlog();
    return h.services.assets.requestUpload(alice, {
      blogId: blog.id,
      filename: 'a.png',
      mime: 'image/png',
      size,
    });
  }

  const put = (token: string, body: Uint8Array, contentType = 'image/png') =>
    h.services.assets.receiveUpload(token, {
      contentType,
      contentLength: body.byteLength,
      body: async () => body.slice().buffer,
    });

  it('accepts an upload token exactly once', async () => {
    const t = await ticket();
    expect(t.uploadPath).toBe(`/api/uploads/${t.token}`);
    expect(await put(t.token, png)).toEqual({ assetId: t.assetId });
    await expectDomainError(put(t.token, png), 'gone');

    const asset = await h.services.assets.finalize(alice, t.assetId);
    expect(asset.status).toBe('ready');
    const media = await h.services.assets.getMedia(asset.r2Key);
    expect(media?.asset.mime).toBe('image/png');
  });

  it('rejects expired tokens, wrong types and wrong sizes', async () => {
    const t = await ticket();
    await expectDomainError(put(t.token, png, 'image/jpeg'), 'unsupported_media_type');
    await expectDomainError(put(t.token, new Uint8Array(png.byteLength + 1)), 'payload_too_large');
    // header-level rejections do not burn the token
    expect(await put(t.token, png)).toEqual({ assetId: t.assetId });

    const t2 = await h.services.assets.requestUpload(alice, {
      blogId: (await h.services.blogs.getBlogByHandle('alice')).blog.id,
      filename: null,
      mime: 'image/png',
      size: 8,
    });
    h.clock.advanceMinutes(16);
    await expectDomainError(put(t2.token, png), 'gone');
    await expectDomainError(put('not-a-token', png), 'not_found');
  });

  it('does not serve or finalize assets that were never uploaded', async () => {
    const t = await ticket();
    const asset = await h.services.context.repo.getAsset(t.assetId);
    expect(await h.services.assets.getMedia(asset?.r2Key ?? '')).toBeNull();
    await expectDomainError(h.services.assets.finalize(alice, t.assetId), 'invalid_state');
  });

  it('validates direct uploads and permissions', async () => {
    const { blog } = await aliceBlog();
    await expectDomainError(
      h.services.assets.uploadDirect(alice, {
        blogId: blog.id,
        filename: 'x.svg',
        mime: 'image/svg+xml',
        body: new ArrayBuffer(4),
      }),
      'unsupported_media_type',
    );
    const mallory = h.addUser('mallory');
    await expectDomainError(
      h.services.assets.requestUpload(mallory, {
        blogId: blog.id,
        filename: null,
        mime: 'image/png',
        size: 1,
      }),
      'forbidden',
    );
    const asset = await h.services.assets.uploadDirect(alice, {
      blogId: blog.id,
      filename: 'a.png',
      mime: 'image/png',
      body: png.slice().buffer,
    });
    expect(asset.status).toBe('ready');
    expect(h.blobs.objects.get(asset.r2Key)?.bytes.byteLength).toBe(png.byteLength);
  });
});

describe('feeds and public reads', () => {
  it('builds RSS and Atom from published posts only', async () => {
    const { post, revision } = await draft();
    await h.services.posts.createDraft(alice, {
      blogId: post.blogId,
      slug: 'secret',
      title: 'Secret draft',
      bodyMd: 'nope',
    });
    await publish(post.id, revision.id);

    const rss = await h.services.public.instanceFeed('https://blog.example', 'rss');
    expect(rss).toContain('<title>Hello</title>');
    expect(rss).toContain('<link>https://blog.example/@alice/hello</link>');
    expect(rss).not.toContain('Secret draft');

    const atom = await h.services.public.blogFeed('https://blog.example', 'alice', 'atom');
    expect(atom).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
    expect(atom).toContain('href="https://blog.example/@alice/feed.xml"');

    const profile = await h.services.public.getProfile('alice');
    expect(profile.posts.map((p) => p.slug)).toEqual(['hello']);
    await expectDomainError(h.services.public.getPost('alice', 'secret'), 'not_found');
  });

  it('lists the newest first by first publication, not by the latest revision', async () => {
    const { blog } = await aliceBlog();
    const older = await draft(alice, blog.id);
    await publish(older.post.id, older.revision.id);
    h.clock.advanceMinutes(60);
    const newer = await h.services.posts.createDraft(alice, {
      blogId: blog.id,
      slug: 'newer',
      title: 'Newer',
      bodyMd: 'newer',
    });
    await publish(newer.post.id, newer.revision.id);
    // An import (or a later edit) gives the older post a newer published revision.
    h.database.sqlite
      .prepare('UPDATE revisions SET published_at = ? WHERE id = ?')
      .run(Date.now() + 86_400_000, older.revision.id);

    const latest = await h.services.site.latestPosts(10);
    expect(latest.map((p) => p.slug)).toEqual(['newer', 'hello']);
    const rss = await h.services.public.instanceFeed('https://blog.example', 'rss');
    expect(rss.indexOf('<title>Newer</title>')).toBeLessThan(rss.indexOf('<title>Hello</title>'));
  });
});
