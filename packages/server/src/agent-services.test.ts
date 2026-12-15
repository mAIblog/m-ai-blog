import { DomainError, sessionPrincipal, type Principal } from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createHarness, createTestApp, type Harness } from './testing.ts';

let h: Harness;
let alice: Principal;
let blogId: string;

beforeEach(async () => {
  h = createHarness({ previewSecret: 'secret-for-tests', publishMode: 'immediate' });
  alice = h.addUser('alice');
  blogId = (
    await h.services.blogs.createUserBlog(alice, { handle: 'alice', displayName: 'A', title: 'A' })
  ).blog.id;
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

const draft = (principal: Principal, body = 'The quick brown fox.\n', topics = ['cloudflare']) =>
  h.services.posts.createDraft(principal, {
    blogId,
    title: 'Post',
    bodyMd: body,
    frontmatter: { topics },
  });

describe('agent publish policy', () => {
  const agent = () => h.agent('alice', 'claude');

  it('is closed by default and to web sessions', async () => {
    const { post, revision } = await draft(agent());
    await expectDomainError(
      h.services.posts.agentPublish(agent(), post.id, { revisionId: revision.id }),
      'forbidden',
      'agent_policy',
    );
    await expectDomainError(
      h.services.posts.agentPublish(alice, post.id, { revisionId: revision.id }),
      'forbidden',
      'agent_only',
    );
    // Agents can never use the human approve path.
    await h.services.posts.requestReview(agent(), post.id, { revisionId: revision.id });
    await expectDomainError(
      h.services.posts.approve(agent(), post.id, { revisionId: revision.id }),
      'forbidden',
      'session_required',
    );
  });

  it('schedules after the grace period (even in immediate mode) and counts the daily limit', async () => {
    await h.services.agentPolicies.update(alice, blogId, {
      autoPublishEnabled: true,
      dailyLimit: 1,
      graceMinutes: 15,
    });
    const first = await draft(agent());
    const result = await h.services.posts.agentPublish(agent(), first.post.id, {
      revisionId: first.revision.id,
      changeNote: 'by agent',
    });
    expect(result.post.status).toBe('scheduled');
    expect(result.approval.agentClientId).toBe('claude');
    expect(result.dispatch).toBe('queue');
    expect(h.jobs.sent[0]?.delaySeconds).toBe(15 * 60);

    // A human can still cancel during the grace period.
    await h.services.posts.cancelSchedule(alice, first.post.id);
    const second = await draft(agent());
    await expectDomainError(
      h.services.posts.agentPublish(agent(), second.post.id, { revisionId: second.revision.id }),
      'rate_limited',
      'agent_policy',
    );
    // audit_log.created_at is wall-clock time (the fake clock only drives the service), so the
    // 24h window has to start after the real time of the quota rows written above.
    h.clock.current = new Date(
      Math.max(h.clock.now().getTime(), Date.now()) + (24 * 60 + 1) * 60_000,
    );
    const later = await h.services.posts.agentPublish(agent(), second.post.id, {
      revisionId: second.revision.id,
    });
    expect(later.post.status).toBe('scheduled');
    h.clock.advanceMinutes(15);
    const published = await h.services.posts.executePublish({
      postId: second.post.id,
      revisionId: second.revision.id,
    });
    expect(published.status).toBe('published');
    const audit = h.database.sqlite
      .prepare("SELECT agent_client_id FROM audit_log WHERE action = 'post.publish'")
      .all();
    expect(audit).toEqual([{ agent_client_id: 'claude' }]);
  });

  it('lets a human deliver an agent-scheduled post now, but never the agent', async () => {
    await h.services.agentPolicies.update(alice, blogId, {
      autoPublishEnabled: true,
      graceMinutes: 60,
    });
    const { post, revision } = await draft(agent());
    await h.services.posts.agentPublish(agent(), post.id, { revisionId: revision.id });
    await expectDomainError(
      h.services.posts.deliverNow(agent(), post.id),
      'forbidden',
      'session_required',
    );
    const result = await h.services.posts.deliverNow(alice, post.id);
    expect(result.post).toMatchObject({
      status: 'published',
      publishedRevisionId: revision.id,
      federationState: 'delivered',
    });
    h.clock.advanceMinutes(60);
    expect(
      await h.services.posts.executePublish({ postId: post.id, revisionId: revision.id }),
    ).toEqual({ status: 'skipped', reason: 'not_scheduled' });
    const audit = h.database.sqlite
      .prepare(
        "SELECT action, actor_user_id, agent_client_id FROM audit_log WHERE action IN ('post.publish', 'post.deliver_now') ORDER BY created_at, rowid",
      )
      .all();
    expect(audit).toEqual([
      { action: 'post.publish', actor_user_id: 'alice', agent_client_id: 'claude' },
      { action: 'post.deliver_now', actor_user_id: 'alice', agent_client_id: null },
    ]);
  });

  it('after_grace publishes on the site after the grace period and delivers with it', async () => {
    const federated: string[] = [];
    h.hooks.on('post:federate', ({ revision }) => {
      federated.push(revision.id);
    });
    await h.services.agentPolicies.update(alice, blogId, {
      autoPublishEnabled: true,
      graceMinutes: 15,
    });
    expect((await h.services.agentPolicies.get(alice, blogId)).agentSitePublish).toBe(
      'after_grace',
    );
    const { post, revision } = await draft(agent());
    const result = await h.services.posts.agentPublish(agent(), post.id, {
      revisionId: revision.id,
    });
    const due = h.clock.now().getTime() + 15 * 60_000;
    expect(result.post).toMatchObject({ status: 'scheduled', federationState: null });
    expect(result.post.scheduledAt?.getTime()).toBe(due);
    expect(result.post.federationDueAt?.getTime()).toBe(due);
    h.clock.advanceMinutes(15);
    const published = await h.services.posts.executePublish({
      postId: post.id,
      revisionId: revision.id,
    });
    // No second grace period: the delivery goes out with the site publish.
    expect(published.status === 'published' && published.post.federationState).toBe('delivered');
    expect(federated).toEqual([revision.id]);
    expect(h.jobs.sent.filter((s) => s.message.type === 'post.federate')).toEqual([]);
  });

  it('immediate shows the post on the site now and delivers it after the grace period', async () => {
    const federated: string[] = [];
    h.hooks.on('post:federate', ({ revision }) => {
      federated.push(revision.id);
    });
    const admin = h.addUser('admin', 'admin');
    await h.services.settings.updateInstanceGeneral(admin, { publishGraceMinutes: 30 });
    await h.services.agentPolicies.update(alice, blogId, {
      autoPublishEnabled: true,
      graceMinutes: 15,
      agentSitePublish: 'immediate',
    });
    const { post, revision } = await draft(agent());
    const result = await h.services.posts.agentPublish(agent(), post.id, {
      revisionId: revision.id,
    });
    expect(result.dispatch).toBe('immediate');
    expect(result.post).toMatchObject({ status: 'published', federationState: 'pending' });
    // The longer of the policy and the instance grace period.
    expect(result.post.federationDueAt?.getTime()).toBe(h.clock.now().getTime() + 30 * 60_000);
    expect(h.jobs.sent).toEqual([
      { message: { type: 'post.federate', postId: post.id }, delaySeconds: 30 * 60 },
    ]);
    expect(federated).toEqual([]);
    h.clock.advanceMinutes(30);
    expect((await h.services.posts.executeFederate({ postId: post.id })).status).toBe('delivered');
    expect(federated).toEqual([revision.id]);
  });

  it('restricts topics and needs an approver behind the token', async () => {
    await h.services.agentPolicies.update(alice, blogId, {
      autoPublishEnabled: true,
      allowedTopics: ['Cloudflare'],
    });
    const off = await draft(agent(), 'x', ['php']);
    const error = await expectDomainError(
      h.services.posts.agentPublish(agent(), off.post.id, { revisionId: off.revision.id }),
      'forbidden',
      'agent_policy',
    );
    expect(error.details?.rule).toBe('topics');

    // An org author cannot approve, so an agent acting for them cannot publish either.
    const org = await h.services.blogs.createOrgBlog(alice, {
      handle: 'org',
      displayName: 'O',
      title: 'O',
    });
    h.addUser('bob');
    await h.services.blogs.addOrgMember(alice, org.blog.id, { userId: 'bob', role: 'author' });
    await h.services.agentPolicies.update(alice, org.blog.id, { autoPublishEnabled: true });
    const bobAgent = h.agent('bob', 'claude');
    const bobs = await h.services.posts.createDraft(bobAgent, {
      blogId: org.blog.id,
      title: 't',
      bodyMd: 'b',
    });
    await expectDomainError(
      h.services.posts.agentPublish(bobAgent, bobs.post.id, { revisionId: bobs.revision.id }),
      'forbidden',
      'approve_capability_required',
    );
  });

  it('only lets blog managers change the policy from a web session', async () => {
    await expectDomainError(
      h.services.agentPolicies.update(agent(), blogId, { autoPublishEnabled: true }),
      'forbidden',
      'session_required',
    );
    const view = await h.services.agentPolicies.get(agent(), blogId);
    expect(view).toMatchObject({ autoPublishEnabled: false, dailyLimit: 3, canEdit: false });
  });
});

describe('suggestions', () => {
  it('accepts an agent suggestion as a new human revision marked AI-assisted', async () => {
    const { post, revision } = await draft(alice);
    const [s] = await h.services.suggestions.create(h.agent('alice', 'claude'), revision.id, [
      { originalText: 'quick', replacement: 'slow', comment: 'tone' },
    ]);
    expect(s).toMatchObject({ rangeStart: 4, rangeEnd: 9, status: 'open', authorKind: 'agent' });

    await expectDomainError(
      h.services.suggestions.accept(h.agent('alice', 'claude'), s?.id ?? ''),
      'forbidden',
      'session_required',
    );
    const result = await h.services.suggestions.accept(alice, s?.id ?? '');
    expect(result.revision).toMatchObject({
      bodyMd: 'The slow brown fox.\n',
      authorKind: 'human',
      agentClientId: 'claude',
      number: 2,
    });
    expect(result.suggestion).toMatchObject({
      status: 'accepted',
      appliedRevisionId: result.revision.id,
    });
    expect(result.post.headRevisionId).toBe(result.revision.id);
    expect(await h.services.suggestions.list(alice, post.id, 'open')).toEqual([]);
  });

  it('re-anchors on a newer head and rejects stale or resolved ones', async () => {
    const { post, revision } = await draft(alice);
    const agent = h.agent('alice', 'claude');
    const [brown, fox] = await h.services.suggestions.create(agent, revision.id, [
      { originalText: 'brown', replacement: 'red' },
      { originalText: 'fox', replacement: 'cat' },
    ]);
    await h.services.posts.updateDraft(alice, post.id, {
      baseRevisionId: revision.id,
      bodyMd: 'Intro. The quick brown dog.\n',
    });
    const moved = await h.services.suggestions.accept(alice, brown?.id ?? '');
    expect(moved.revision.bodyMd).toBe('Intro. The quick red dog.\n');
    await expectDomainError(
      h.services.suggestions.accept(alice, fox?.id ?? ''),
      'conflict',
      'suggestion_stale',
    );
    await h.services.suggestions.reject(alice, fox?.id ?? '');
    await expectDomainError(h.services.suggestions.reject(alice, fox?.id ?? ''), 'invalid_state');
  });

  it('validates ranges', async () => {
    const { revision } = await draft(alice);
    await expectDomainError(
      h.services.suggestions.create(alice, revision.id, [
        { rangeStart: 5, rangeEnd: 999, replacement: 'x' },
      ]),
      'validation',
    );
  });

  it('is exposed over the HTTP API', async () => {
    const { post, revision } = await draft(alice);
    const { request } = createTestApp(h);
    const created = await request(`/api/posts/${post.id}/suggestions`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({
        revisionId: revision.id,
        suggestions: [{ rangeStart: 0, rangeEnd: 3, replacement: 'A' }],
      }),
    });
    expect(created.status).toBe(201);
    const { suggestions } = (await created.json()) as { suggestions: Array<{ id: string }> };
    const list = await request(`/api/posts/${post.id}/suggestions?status=open`, { user: 'alice' });
    expect(((await list.json()) as { suggestions: unknown[] }).suggestions).toHaveLength(1);
    const agentAccept = await request(`/api/suggestions/${suggestions[0]?.id}/accept`, {
      method: 'POST',
      user: 'alice',
      agent: 'claude',
    });
    expect(agentAccept.status).toBe(403);
    const accepted = await request(`/api/suggestions/${suggestions[0]?.id}/accept`, {
      method: 'POST',
      user: 'alice',
    });
    expect(accepted.status).toBe(200);
    expect(((await accepted.json()) as { revision: { bodyMd: string } }).revision.bodyMd).toBe(
      'A quick brown fox.\n',
    );
  });
});

describe('previews', () => {
  it('signs expiring links to unpublished revisions', async () => {
    const { post, revision } = await draft(alice);
    const link = await h.services.previews.createLink(alice, post.id, { ttlSeconds: 600 });
    expect(link.path).toBe(`/preview/${link.token}`);
    const resolved = await h.services.previews.resolve(link.token);
    expect(resolved.revision.id).toBe(revision.id);
    expect(resolved.html).toContain('quick brown fox');

    await expectDomainError(
      h.services.previews.resolve(`${link.token.slice(0, -2)}xx`),
      'not_found',
    );
    const forged = link.token.replace(revision.id, crypto.randomUUID());
    await expectDomainError(h.services.previews.resolve(forged), 'not_found');
    h.clock.advanceMinutes(11);
    await expectDomainError(h.services.previews.resolve(link.token), 'gone');

    const bob = h.addUser('bob');
    await expectDomainError(h.services.previews.createLink(bob, post.id), 'not_found');
  });

  it('reports broken media and internal links', async () => {
    const { revision } = await draft(
      alice,
      '![a](/media/blogs/none.png)\n[x](/@alice/missing)\n[y](http://example.com)\n',
    );
    const warnings = await h.services.previews.warnings(sessionPrincipal('alice'), revision.id);
    expect(warnings.map((w) => w.code)).toEqual([
      'broken-media',
      'broken-internal-link',
      'insecure-link',
    ]);
  });

  it('serves preview links over the HTTP API', async () => {
    const { post } = await draft(alice);
    const { request } = createTestApp(h);
    const res = await request(`/api/posts/${post.id}/preview-link`, {
      method: 'POST',
      user: 'alice',
      body: '{}',
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { url: string }).url).toMatch(/\/preview\/[0-9a-f-]+\.\d+\./);
  });
});

describe('agent policy API', () => {
  it('reads and updates the policy', async () => {
    const { request } = createTestApp(h);
    const put = await request(`/api/blogs/${blogId}/agent-policy`, {
      method: 'PUT',
      user: 'alice',
      body: JSON.stringify({
        autoPublishEnabled: true,
        dailyLimit: 5,
        allowedTopics: [' React ', 'react'],
      }),
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({
      autoPublishEnabled: true,
      dailyLimit: 5,
      allowedTopics: ['react'],
      canEdit: true,
    });
    const asAgent = await request(`/api/blogs/${blogId}/agent-policy`, {
      method: 'PUT',
      user: 'alice',
      agent: 'claude',
      body: JSON.stringify({ dailyLimit: 50 }),
    });
    expect(asAgent.status).toBe(403);
  });
});

describe('deliver_now (agent expedites delivery)', () => {
  const agent = (clientId = 'claude') => h.agent('alice', clientId);
  let admin: Principal;

  /** A post on the site whose delivery waits (agent publish with agentSitePublish: immediate). */
  async function pendingPost(policy: Record<string, unknown> = {}) {
    admin = h.addUser('admin', 'admin');
    await h.services.settings.updateInstanceGeneral(admin, { allowAgentExpedite: true });
    await h.services.agentPolicies.update(alice, blogId, {
      autoPublishEnabled: true,
      dailyLimit: 5,
      agentSitePublish: 'immediate',
      allowAgentExpedite: true,
      ...policy,
    });
    const { post, revision } = await draft(agent());
    const published = await h.services.posts.agentPublish(agent(), post.id, {
      revisionId: revision.id,
    });
    expect(published.post.federationState).toBe('pending');
    return { post, revision };
  }

  const confirm = async (postId: string, clientId?: string) => {
    const first = await h.services.posts.agentDeliverNow(agent(clientId), postId);
    if (first.status !== 'confirmation_required') throw new Error('expected a confirmation');
    return first;
  };

  it('confirms in two steps, delivers once, audits and notifies the humans', async () => {
    const federated: string[] = [];
    h.hooks.on('post:federate', ({ revision }) => {
      federated.push(revision.id);
    });
    const { post, revision } = await pendingPost();
    const first = await confirm(post.id);
    expect(first).toMatchObject({
      postId: post.id,
      title: 'Post',
      revisionId: revision.id,
      revisionNumber: 1,
      destinations: { servers: 0, followers: 0 },
    });
    expect(first.confirmToken.length).toBeGreaterThan(20);
    expect(first.confirmAfter.getTime() - h.clock.now().getTime()).toBe(30_000);
    expect(first.expiresAt.getTime() - h.clock.now().getTime()).toBe(600_000);
    // Only a hash of the token is stored.
    expect([...h.kv.entries.keys()].some((k) => k.includes(first.confirmToken))).toBe(false);
    expect(federated).toEqual([]);

    const tooSoon = await expectDomainError(
      h.services.posts.agentDeliverNow(agent(), post.id, { confirmToken: first.confirmToken }),
      'invalid_state',
      'too_soon',
    );
    expect(tooSoon.details?.retryAfterSeconds).toBe(30);

    h.clock.current = new Date(h.clock.now().getTime() + 31_000);
    const done = await h.services.posts.agentDeliverNow(agent(), post.id, {
      confirmToken: first.confirmToken,
    });
    expect(done.status).toBe('delivered');
    expect(federated).toEqual([revision.id]);
    await expectDomainError(
      h.services.posts.agentDeliverNow(agent(), post.id, { confirmToken: first.confirmToken }),
      'invalid_state',
      'used',
    );

    const audit = h.database.sqlite
      .prepare(
        "SELECT actor_user_id, agent_client_id FROM audit_log WHERE action = 'post.deliver_now'",
      )
      .all();
    expect(audit).toEqual([{ actor_user_id: 'alice', agent_client_id: 'claude' }]);
    const page = await h.services.notifications.list(alice);
    expect(page.items[0]).toMatchObject({
      kind: 'post_delivered_by_agent',
      subjectId: post.id,
      data: { title: 'Post', agentClientId: 'claude' },
    });
    // A later delivery job finds nothing to do.
    h.clock.advanceMinutes(60);
    expect(await h.services.posts.executeFederate({ postId: post.id })).toEqual({
      status: 'skipped',
      reason: 'not_pending',
    });
  });

  it('rejects expired, foreign and outdated tokens', async () => {
    const { post } = await pendingPost();
    const late = await confirm(post.id);
    h.clock.advanceMinutes(11);
    await expectDomainError(
      h.services.posts.agentDeliverNow(agent(), post.id, { confirmToken: late.confirmToken }),
      'invalid_state',
      'expired',
    );
    await expectDomainError(
      h.services.posts.agentDeliverNow(agent(), post.id, { confirmToken: 'made-up' }),
      'invalid_state',
      'expired',
    );
    // Bound to the client (and user) that asked for it.
    const other = await confirm(post.id);
    h.clock.current = new Date(h.clock.now().getTime() + 31_000);
    await expectDomainError(
      h.services.posts.agentDeliverNow(agent('gpt'), post.id, { confirmToken: other.confirmToken }),
      'invalid_state',
      'expired',
    );

    // A new published revision voids the token.
    const stale = await confirm(post.id);
    const head = await h.services.posts.getPost(alice, post.id);
    const next = await h.services.posts.updateDraft(alice, post.id, {
      baseRevisionId: head.revision.id,
      bodyMd: 'edited during the grace period\n',
    });
    await h.services.posts.requestReview(alice, post.id, { revisionId: next.revision.id });
    const approved = await h.services.posts.approve(alice, post.id, {
      revisionId: next.revision.id,
    });
    expect(approved.post).toMatchObject({
      publishedRevisionId: next.revision.id,
      federationState: 'pending',
    });
    h.clock.current = new Date(h.clock.now().getTime() + 31_000);
    await expectDomainError(
      h.services.posts.agentDeliverNow(agent(), post.id, { confirmToken: stale.confirmToken }),
      'invalid_state',
      'revision_changed',
    );
  });

  it('refuses without the instance or blog switch, the policy, or a published post', async () => {
    const { post } = await pendingPost();
    await expectDomainError(
      h.services.posts.agentDeliverNow(alice, post.id),
      'forbidden',
      'agent_only',
    );
    await h.services.settings.updateInstanceGeneral(admin, { allowAgentExpedite: false });
    await expectDomainError(
      h.services.posts.agentDeliverNow(agent(), post.id),
      'forbidden',
      'expedite_disabled',
    );
    await h.services.settings.updateInstanceGeneral(admin, { allowAgentExpedite: true });
    await h.services.agentPolicies.update(alice, blogId, { allowAgentExpedite: false });
    await expectDomainError(
      h.services.posts.agentDeliverNow(agent(), post.id),
      'forbidden',
      'expedite_disabled',
    );
    await h.services.agentPolicies.update(alice, blogId, {
      allowAgentExpedite: true,
      autoPublishEnabled: false,
    });
    await expectDomainError(
      h.services.posts.agentDeliverNow(agent(), post.id),
      'forbidden',
      'agent_policy',
    );
    await h.services.agentPolicies.update(alice, blogId, {
      autoPublishEnabled: true,
      agentSitePublish: 'after_grace',
    });

    // Not a way to publish on the site early: a post that is only scheduled is refused.
    const { post: scheduled, revision } = await draft(agent());
    const result = await h.services.posts.agentPublish(agent(), scheduled.id, {
      revisionId: revision.id,
    });
    expect(result.post.status).toBe('scheduled');
    await expectDomainError(
      h.services.posts.agentDeliverNow(agent(), scheduled.id),
      'invalid_state',
      'not_published',
    );

    // A delivery a human withheld stays withheld.
    await h.services.posts.withholdDelivery(alice, post.id);
    await expectDomainError(
      h.services.posts.agentDeliverNow(agent(), post.id),
      'forbidden',
      'withheld',
    );
  });

  it('shares the daily limit with agent publishes', async () => {
    const { post } = await pendingPost({ dailyLimit: 2 });
    // One agent publish is used; the first deliver_now still fits.
    const first = await confirm(post.id);
    h.clock.current = new Date(h.clock.now().getTime() + 31_000);
    const second = await draft(agent());
    await h.services.posts.agentPublish(agent(), second.post.id, {
      revisionId: second.revision.id,
    });
    // Two agent actions in 24 hours: the confirmation is refused, and so is a new request.
    await expectDomainError(
      h.services.posts.agentDeliverNow(agent(), post.id, { confirmToken: first.confirmToken }),
      'rate_limited',
      'agent_policy',
    );
    await expectDomainError(
      h.services.posts.agentDeliverNow(agent(), second.post.id),
      'rate_limited',
      'agent_policy',
    );
    // A human's 今すぐ配信 does not count and is not limited.
    await h.services.posts.deliverNow(alice, post.id);
    expect((await h.services.agentPolicies.get(alice, blogId)).publishedInLast24h).toBe(2);
  });
});
