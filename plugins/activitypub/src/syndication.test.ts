import { DomainError, type Principal } from '@m-ai-blog/core';
import type { PluginContext, PluginRuntime } from '@m-ai-blog/plugin-sdk';
import { sqlitePluginDatabase } from '@m-ai-blog/plugin-sdk/testing';
import { attachPlugins, createApp, type ServerEnv } from '@m-ai-blog/server';
import { createHarness, type Harness } from '@m-ai-blog/server/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { ORG_HEADER, safeRemoteUrl, signDelegatedRequest } from './delegation.ts';
import { activityPub } from './index.ts';
import { getApRuntime, type ApRuntime } from './runtime.ts';
import type { ApSettings } from './settings.ts';

// Two instances in one process, talking real ActivityPub (Fedify, HTTP Signatures) through
// a fetch that routes by origin: A hosts the author, B hosts the org.

const A = 'http://a.test';
const B = 'http://b.test';

interface Instance {
  origin: string;
  h: Harness;
  plugins: PluginRuntime;
  runtime: ApRuntime;
  fetch(request: Request): Promise<Response>;
  api(path: string, init?: RequestInit & { user?: string }): Promise<Response>;
}

/** Set by a test to stand in for the adapter-supplied egress of delegated calls. */
let egress: ((request: Request, init?: RequestInit) => Promise<Response>) | null = null;
const env = {
  FEDERATION_ALLOW_PRIVATE_ADDRESS: 'true',
  FEDERATION_EGRESS: {
    fetch: (request: Request, init?: RequestInit) =>
      egress ? egress(request, init) : fetch(request, init),
  },
};

async function instance(origin: string): Promise<Instance> {
  const h = createHarness();
  const plugins = attachPlugins(h.services, {
    plugins: [activityPub],
    db: sqlitePluginDatabase(h.database.sqlite),
    origin,
    env,
  });
  await plugins.ready();
  await plugins.update('activitypub', { settings: { updateDebounceSeconds: 0 } });
  const app = createApp({
    plugins: [activityPub],
    services: () => h.services,
    resolvePrincipal: async (c) => {
      const userId = c.req.header('x-test-user');
      return userId ? { via: 'session', userId } : null;
    },
  });
  const fetch = async (request: Request) => app.fetch(request, env as unknown as ServerEnv);
  return {
    origin,
    h,
    plugins,
    runtime: await getApRuntime(plugins.context(activityPub) as PluginContext<ApSettings>),
    fetch,
    api: (path, init = {}) => {
      const headers = new Headers(init.headers);
      if (init.user) headers.set('x-test-user', init.user);
      if (typeof init.body === 'string') headers.set('content-type', 'application/json');
      return fetch(new Request(`${origin}/api/plugins/activitypub${path}`, { ...init, headers }));
    },
  };
}

let a: Instance;
let b: Instance;
let alice: Principal;
let bob: Principal;
let carol: Principal;
let postId: string;
let orgUri: string;
let orgBlogId: string;
let orgActorId: string;
let bobUri: string;
/** Requests that crossed between the instances (method + URL). */
let wire: string[];
/** Answers a cross-instance request instead of the instance, when set. */
let intercept: ((request: Request) => Response | null) | null;

const reasonOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DomainError);
  return (error as DomainError).details?.reason ?? (error as DomainError).code;
};

async function publish(h: Harness, principal: Principal, id: string, revisionId: string) {
  await h.services.posts.requestReview(principal, id, { revisionId });
  await h.services.posts.approve(principal, id, { revisionId });
  h.clock.advanceMinutes(10);
  await h.services.posts.executeFederate({ postId: id });
}

async function revise(title: string) {
  const current = await a.h.services.posts.getPost(alice, postId);
  const next = await a.h.services.posts.updateDraft(alice, postId, {
    baseRevisionId: current.revision.id,
    title,
    bodyMd: `${title} body\n`,
  });
  await publish(a.h, alice, postId, next.revision.id);
}

const headOf = async () => (await a.h.services.posts.getPost(alice, postId)).revision;

beforeEach(async () => {
  a = await instance(A);
  b = await instance(B);
  wire = [];
  intercept = null;
  egress = null;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? new Request(input, init) : new Request(input, init);
    const target = [a, b].find((i) => i.origin === new URL(request.url).origin);
    if (!target) throw new TypeError(`fetch failed: ${request.url}`);
    wire.push(`${request.method} ${request.url}`);
    return intercept?.(request) ?? target.fetch(request);
  });

  alice = a.h.addUser('alice');
  const { blog } = await a.h.services.blogs.createUserBlog(alice, {
    handle: 'alice',
    displayName: 'Alice',
    title: "Alice's blog",
  });
  const draft = await a.h.services.posts.createDraft(alice, {
    blogId: blog.id,
    slug: 'hello',
    title: 'Hello',
    bodyMd: 'first version\n',
  });
  postId = draft.post.id;
  await publish(a.h, alice, postId, draft.revision.id);

  bob = b.h.addUser('bob');
  // Both servers share one time, as real ones do.
  b.h.clock.current = a.h.clock.now();
  carol = b.h.addUser('carol');
  const org = await b.h.services.blogs.createOrgBlog(bob, {
    handle: 'team',
    displayName: 'Team',
    title: 'Team blog',
  });
  orgBlogId = org.blog.id;
  orgActorId = org.actor.id;
  orgUri = `${B}/users/${org.actor.id}`;
  const own = await b.h.services.blogs.createUserBlog(bob, {
    handle: 'bob',
    displayName: 'Bob',
    title: "Bob's blog",
  });
  bobUri = `${B}/users/${own.actor.id}`;
  await b.h.services.blogs.createUserBlog(carol, {
    handle: 'carol',
    displayName: 'Carol',
    title: "Carol's blog",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  a.h.database.close();
  b.h.database.close();
});

describe('org listing across servers (Offer / Accept / Announce)', () => {
  const offer = () => a.runtime.syndication.offer(alice, postId, orgUri);
  const pending = async () => (await b.runtime.syndication.submissions(bob, orgBlogId)).submissions;
  const listed = () => b.runtime.port().listSyndicatedArticles(orgActorId);
  const placements = async () =>
    (await a.runtime.syndication.overview(alice, postId)).placements.map((p) => p.status);

  it('lists an offered article once an editor accepts it', async () => {
    const placement = await offer();
    expect(placement.status).toBe('pending');
    const [submission] = await pending();
    expect(submission).toMatchObject({
      status: 'pending',
      title: 'Hello',
      objectUri: `${A}/ap/articles/${postId}`,
      url: `${A}/@alice/hello`,
    });
    expect(await listed()).toEqual([]);
    const inbox = await b.h.services.notifications.list(bob);
    expect(inbox.items.map((n) => n.kind)).toContain('syndication_request');

    // Members without the approve capability cannot decide.
    expect(await reasonOf(b.runtime.syndication.decide(carol, submission!.id, true))).toBe(
      'forbidden',
    );
    await b.runtime.syndication.decide(bob, submission!.id, true);

    expect(await placements()).toEqual(['accepted']);
    const articles = await listed();
    expect(articles).toHaveLength(1);
    expect(articles[0]).toMatchObject({
      title: 'Hello',
      url: `${A}/@alice/hello`,
      author: { handle: 'alice', host: 'a.test' },
    });
    expect(articles[0]!.contentHtml).toContain('first version');
    // The org's boost reached the author's server.
    expect(await a.runtime.port().countReactions(postId)).toEqual({
      likes: 0,
      announces: 1,
      emojis: {},
    });
    const told = await a.h.services.notifications.list(alice);
    expect(told.items.map((n) => n.kind)).toContain('syndication_accepted');
    // Deciding twice is refused.
    expect(await reasonOf(b.runtime.syndication.decide(bob, submission!.id, false))).toBe(
      'already_decided',
    );
  });

  it('follows updates and removal of the original', async () => {
    await offer();
    const [submission] = await pending();
    await b.runtime.syndication.decide(bob, submission!.id, true);

    await revise('Second');
    const [article] = await listed();
    expect(article!.title).toBe('Second');
    expect(article!.contentHtml).toContain('Second body');

    await a.h.services.posts.unpublish(alice, postId);
    expect(await listed()).toEqual([]);
    expect(await pending()).toEqual([]);
    expect(await placements()).toEqual(['withdrawn']);
  });

  it('keeps a pending copy current and drops it when the author withdraws', async () => {
    const placement = await offer();
    await revise('Second');
    expect((await pending())[0]!.title).toBe('Second');
    await a.runtime.syndication.withdraw(alice, placement.id);
    expect(await pending()).toEqual([]);
    expect(await placements()).toEqual(['withdrawn']);
    // A withdrawn offer can be made again.
    await offer();
    expect((await pending())[0]!.status).toBe('pending');
  });

  it('tells the author when the org rejects or later unlists', async () => {
    await offer();
    const [first] = await pending();
    await b.runtime.syndication.decide(bob, first!.id, false);
    expect(await placements()).toEqual(['rejected']);
    expect(await reasonOf(b.runtime.syndication.decide(bob, first!.id, true))).toBe(
      'already_decided',
    );

    await offer();
    const again = (await pending()).find((s) => s.status === 'pending');
    await b.runtime.syndication.decide(bob, again!.id, true);
    expect(await listed()).toHaveLength(1);
    await b.runtime.syndication.unlist(bob, again!.id);
    expect(await listed()).toEqual([]);
    expect(await placements()).toEqual(['withdrawn']);
  });

  it('refuses drafts, people and repeated offers', async () => {
    expect(await reasonOf(a.runtime.syndication.offer(alice, postId, bobUri))).toBe('not_a_group');
    await offer();
    expect(await reasonOf(offer())).toBe('already_offered');
    const draft = await a.h.services.posts.createDraft(alice, {
      blogId: (await a.h.services.posts.getPost(alice, postId)).post.blogId,
      slug: 'draft',
      title: 'Draft',
      bodyMd: 'x\n',
    });
    expect(await reasonOf(a.runtime.syndication.offer(alice, draft.post.id, orgUri))).toBe(
      'not_published',
    );
  });

  it('serves the approval API to members of the org only', async () => {
    await offer();
    expect((await b.api(`/blogs/${orgBlogId}/submissions`)).status).toBe(403);
    expect((await b.api(`/blogs/${orgBlogId}/submissions`, { user: 'carol' })).status).toBe(403);
    const res = await b.api(`/blogs/${orgBlogId}/submissions`, { user: 'bob' });
    const body = (await res.json()) as { canDecide: boolean; submissions: Array<{ id: string }> };
    expect(body.canDecide).toBe(true);
    const id = body.submissions[0]!.id;
    expect(
      (await b.api(`/submissions/${id}/accept`, { method: 'POST', user: 'carol' })).status,
    ).toBe(403);
    expect((await b.api(`/submissions/${id}/accept`, { method: 'POST', user: 'bob' })).status).toBe(
      200,
    );
    expect((await b.api(`/submissions/${id}`, { method: 'DELETE', user: 'bob' })).status).toBe(204);
    expect(await listed()).toEqual([]);
  });
});

describe('delegated editing (edit grants + HTTP Signatures)', () => {
  interface Remote {
    post: { status: string; headRevisionId: string };
    revision: { id: string; title: string; bodyMd: string; authorActorUri: string | null };
  }

  const grant = (operations: Array<'suggest' | 'edit' | 'publish'> = ['edit']) =>
    a.runtime.syndication.grant(alice, postId, { org: orgUri, operations, expiresInDays: 30 });
  const received = async () => (await b.runtime.syndication.remoteGrants(bob))[0]!;
  const read = (id: string, principal = bob) =>
    b.runtime.syndication.remoteCall<Remote>(principal, id, { method: 'GET', path: '' });
  const save = (id: string, base: string, title: string, principal = bob) =>
    b.runtime.syndication.remoteCall<Remote & { created: boolean }>(principal, id, {
      method: 'PUT',
      path: '/draft',
      ifMatch: base,
      body: { title, bodyMd: `${title} by the org\n` },
    });
  const auditOf = (action: string) =>
    a.h.database.sqlite
      .prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY rowid')
      .all(action) as Array<Record<string, unknown>>;
  /** A request signed by a member of B, sent to A's delegated API directly. */
  const signed = async (
    principal: Principal,
    call: { method: 'GET' | 'PUT' | 'POST'; path?: string; ifMatch?: string; body?: unknown },
  ) => {
    const actor = await b.h.services.context.repo.findActorByUserId(principal.userId);
    return signDelegatedRequest(
      b.runtime.context(),
      actor!.id,
      {
        url: `${A}/api/federated/posts/${postId}${call.path ?? ''}`,
        method: call.method,
        orgActorUri: orgUri,
        ...(call.ifMatch && { ifMatch: call.ifMatch }),
        ...(call.body !== undefined && { body: call.body }),
      },
      b.h.clock.now(),
    );
  };
  const reasonIn = async (response: Response) => {
    const body = (await response.json()) as { reason?: string; details?: { reason?: string } };
    return body.details?.reason ?? body.reason;
  };

  it('tells the org about a grant and lets its members edit as themselves', async () => {
    const created = await grant();
    const remote = await received();
    expect(remote).toMatchObject({
      state: 'active',
      title: 'Hello',
      operations: ['edit'],
      grantUri: `${A}/ap/grants/${created.id}`,
      apiUrl: `${A}/api/federated/posts/${postId}`,
      postUrl: `${A}/@alice/hello`,
    });
    const inbox = await b.h.services.notifications.list(bob);
    expect(inbox.items.map((n) => n.kind)).toContain('edit_grant_received');

    const before = await read(remote.id);
    expect(before.revision.title).toBe('Hello');
    const saved = await save(remote.id, before.revision.id, 'Edited');
    expect(saved.created).toBe(true);

    // The revision is the member's, not the author's and not the org's.
    const head = await headOf();
    expect(head).toMatchObject({
      title: 'Edited',
      authorUserId: null,
      authorActorUri: bobUri,
      parentId: before.revision.id,
    });
    expect(auditOf('post.delegated_update_draft')).toEqual([
      expect.objectContaining({
        actor_user_id: null,
        actor_uri: bobUri,
        grant_id: created.id,
        target_id: postId,
        revision_id: head.id,
      }),
    ]);
    const metadata = JSON.parse(String(auditOf('post.delegated_update_draft')[0]!.metadata));
    expect(metadata).toMatchObject({ orgActorUri: orgUri });
    const told = await a.h.services.notifications.list(alice);
    expect(told.items.map((n) => n.kind)).toContain('delegated_edit');
    // The published version is untouched: delegated edits ride the author's approval flow.
    const post = await a.h.services.posts.getPost(alice, postId);
    expect(post.post.publishedRevisionId).toBe(before.revision.id);
  });

  it('stops at request_review without the publish operation', async () => {
    await grant();
    const remote = await received();
    const before = await read(remote.id);
    const saved = await save(remote.id, before.revision.id, 'Edited');
    const publish = b.runtime.syndication.remoteCall(bob, remote.id, {
      method: 'POST',
      path: '/publish',
      ifMatch: saved.revision.id,
      body: {},
    });
    expect(await reasonOf(publish)).toBe('operation_not_granted');
    const review = await b.runtime.syndication.remoteCall<{ post: { status: string } }>(
      bob,
      remote.id,
      { method: 'POST', path: '/review', ifMatch: saved.revision.id, body: { note: 'please' } },
    );
    expect(review.post.status).toBe('awaiting_approval');
    expect(auditOf('delegation.denied')).toEqual([
      expect.objectContaining({ actor_uri: bobUri, target_id: postId }),
    ]);
  });

  it('publishes through the grant when the author allowed it', async () => {
    await grant(['edit', 'publish']);
    const remote = await received();
    const before = await read(remote.id);
    const saved = await save(remote.id, before.revision.id, 'Edited');
    await b.runtime.syndication.remoteCall(bob, remote.id, {
      method: 'POST',
      path: '/publish',
      ifMatch: saved.revision.id,
      body: {},
    });
    const post = await a.h.services.posts.getPost(alice, postId);
    expect(post.post.status).toBe('scheduled');
    expect(auditOf('post.delegated_publish')).toEqual([
      expect.objectContaining({ actor_uri: bobUri }),
    ]);
  });

  it('limits suggest-only grants to suggestions', async () => {
    await grant(['suggest']);
    const remote = await received();
    const before = await read(remote.id);
    expect(await reasonOf(save(remote.id, before.revision.id, 'Edited'))).toBe(
      'operation_not_granted',
    );
    await b.runtime.syndication.remoteCall(bob, remote.id, {
      method: 'POST',
      path: '/suggestions',
      ifMatch: before.revision.id,
      body: { suggestions: [{ rangeStart: 0, rangeEnd: 5, replacement: 'second', comment: null }] },
    });
    const suggestions = await a.h.services.suggestions.list(alice, postId);
    expect(suggestions).toHaveLength(1);
    expect((await headOf()).id).toBe(before.revision.id);
  });

  it('requires a signature, org membership, a grant and If-Match', async () => {
    await grant();
    const head = (await headOf()).id;
    const url = `${A}/api/federated/posts/${postId}`;

    const unsigned = await a.fetch(new Request(url, { headers: { [ORG_HEADER]: orgUri } }));
    expect(unsigned.status).toBe(401);
    expect(await reasonIn(unsigned)).toBe('unsigned');

    // carol has an actor on B but is not a member of the org.
    const outsider = await a.fetch(await signed(carol, { method: 'GET' }));
    expect(outsider.status).toBe(403);
    expect(await reasonIn(outsider)).toBe('not_org_member');

    // A valid signature does not survive a changed header or body.
    const forged = await signed(bob, { method: 'GET' });
    const headers = new Headers(forged.headers);
    headers.set(ORG_HEADER, `${B}/users/someone-else`);
    expect((await a.fetch(new Request(url, { headers }))).status).toBe(401);
    const put = await signed(bob, {
      method: 'PUT',
      path: '/draft',
      ifMatch: head,
      body: { title: 'Signed' },
    });
    const swapped = await a.fetch(
      new Request(put.url, {
        method: 'PUT',
        headers: put.headers,
        body: JSON.stringify({ title: 'Swapped' }),
      }),
    );
    expect(swapped.status).toBe(401);

    const blind = await a.fetch(
      await signed(bob, { method: 'PUT', path: '/draft', body: { title: 'No base' } }),
    );
    expect(blind.status).toBe(428);
    expect(await reasonIn(blind)).toBe('precondition_required');

    // Another post of the same author is not covered by the grant.
    const other = await a.h.services.posts.createDraft(alice, {
      blogId: (await a.h.services.posts.getPost(alice, postId)).post.blogId,
      slug: 'other',
      title: 'Other',
      bodyMd: 'x\n',
    });
    const elsewhere = await signDelegatedRequest(
      b.runtime.context(),
      (await b.h.services.context.repo.findActorByUserId('bob'))!.id,
      { url: `${A}/api/federated/posts/${other.post.id}`, method: 'GET', orgActorUri: orgUri },
      b.h.clock.now(),
    );
    const denied = await a.fetch(elsewhere);
    expect(denied.status).toBe(403);
    expect(await reasonIn(denied)).toBe('grant_mismatch');
    expect((await headOf()).id).toBe(head);
  });

  it('rejects replays: outside the time window, and a repeated write', async () => {
    await grant();
    const head = (await headOf()).id;
    const write = await signed(bob, {
      method: 'PUT',
      path: '/draft',
      ifMatch: head,
      body: { title: 'Once' },
    });
    const replay = write.clone();
    const late = write.clone();
    expect((await a.fetch(write)).status).toBe(201);
    const after = (await headOf()).id;

    // Inside the window the signature still verifies, but If-Match names the old head.
    const second = await a.fetch(replay);
    expect(second.status).toBe(409);
    expect((await headOf()).id).toBe(after);

    a.h.clock.advanceMinutes(6);
    const third = await a.fetch(late);
    expect(third.status).toBe(401);
    expect(await reasonIn(third)).toBe('invalid_signature');

    // A request dated in the future is refused the same way.
    b.h.clock.advanceMinutes(20);
    expect((await a.fetch(await signed(bob, { method: 'GET' }))).status).toBe(401);
  });

  it('follows a key rotation with a single refetch', async () => {
    await grant();
    const remote = await received();
    await read(remote.id);
    const keyFetches = () => wire.filter((line) => line === `GET ${bobUri}`).length;

    // bob's actor gets new keys; A still has the old one cached.
    b.h.database.sqlite
      .prepare('DELETE FROM ap_keys WHERE actor_id = ?')
      .run(bobUri.split('/').pop());
    const before = keyFetches();
    const again = await read(remote.id);
    expect(again.revision.title).toBe('Hello');
    expect(keyFetches() - before).toBeGreaterThanOrEqual(1);
    expect(keyFetches() - before).toBeLessThanOrEqual(3);
    // The new key is cached: the next request asks for nothing.
    const cached = keyFetches();
    await read(remote.id);
    expect(keyFetches()).toBe(cached);

    // A signature made with a key that is no longer published fails after that one retry.
    const request = await signed(bob, { method: 'GET' });
    b.h.database.sqlite
      .prepare('DELETE FROM ap_keys WHERE actor_id = ?')
      .run(bobUri.split('/').pop());
    await read(remote.id);
    const retired = keyFetches();
    const stale = await a.fetch(request);
    expect(stale.status).toBe(401);
    expect(keyFetches() - retired).toBeLessThanOrEqual(3);
  });

  it('refuses the next request after the author revokes', async () => {
    const created = await grant();
    const remote = await received();
    const before = await read(remote.id);
    await a.runtime.syndication.revoke(alice, created.id);

    // The org heard about it (Undo{Offer}) ...
    expect((await received()).state).toBe('revoked');
    expect(await reasonOf(read(remote.id))).toBe('grant_revoked');
    // ... and the author's server refuses regardless of what the org believes.
    const direct = await a.fetch(
      await signed(bob, {
        method: 'PUT',
        path: '/draft',
        ifMatch: before.revision.id,
        body: { title: 'Too late' },
      }),
    );
    expect(direct.status).toBe(403);
    expect(await reasonIn(direct)).toBe('grant_revoked');
    expect((await headOf()).id).toBe(before.revision.id);
  });

  it('refuses a grant whose creator lost the rights, and shows it as invalid', async () => {
    await grant(['edit', 'publish']);
    const remote = await received();
    const before = await read(remote.id);
    const overview = async () => (await a.runtime.syndication.overview(alice, postId)).grants[0]!;
    expect((await overview()).state).toBe('active');

    a.h.database.sqlite
      .prepare("UPDATE users SET status = 'suspended' WHERE id = ?")
      .run(alice.userId);
    expect((await overview()).state).toBe('invalid');
    expect(await reasonOf(read(remote.id))).toBe('grantor_lacks_permission');
    expect(await reasonOf(save(remote.id, before.revision.id, 'Edited'))).toBe(
      'grantor_lacks_permission',
    );
    const direct = await a.fetch(
      await signed(bob, {
        method: 'POST',
        path: '/publish',
        ifMatch: before.revision.id,
        body: {},
      }),
    );
    expect(direct.status).toBe(403);
    expect(await reasonIn(direct)).toBe('grantor_lacks_permission');
    expect((await headOf()).id).toBe(before.revision.id);
    expect(auditOf('post.delegated_publish')).toEqual([]);
    // Unlike a revocation, this can come back: the org keeps its copy of the grant.
    expect((await received()).state).toBe('active');
  });

  it('sends delegated calls through the egress port, without following redirects', async () => {
    await grant();
    const remote = await received();
    const seen: Array<{ url: string; redirect: unknown }> = [];
    egress = async (request, init) => {
      seen.push({ url: request.url, redirect: init?.redirect });
      return fetch(request, init);
    };
    await read(remote.id);
    expect(seen).toEqual([{ url: `${A}/api/federated/posts/${postId}`, redirect: 'manual' }]);

    egress = async () => {
      throw new TypeError('refused: private address');
    };
    expect(await reasonOf(read(remote.id))).toBe('delivery_failed');
  });

  it('drops a removed member once the member cache expires', async () => {
    await grant();
    const dave = b.h.addUser('dave');
    await b.h.services.blogs.createUserBlog(dave, {
      handle: 'dave',
      displayName: 'Dave',
      title: "Dave's blog",
    });
    // The member list is cached from here on ...
    expect((await a.fetch(await signed(bob, { method: 'GET' }))).status).toBe(200);
    await b.h.services.blogs.addOrgMember(bob, orgBlogId, { userId: 'dave', role: 'author' });
    // ... but someone who just joined is not held back by it for long.
    a.h.clock.advanceMinutes(1);
    b.h.clock.advanceMinutes(1);
    expect((await a.fetch(await signed(dave, { method: 'GET' }))).status).toBe(200);

    b.h.database.sqlite.prepare('DELETE FROM org_members WHERE user_id = ?').run('dave');
    // Still cached (default 300 s) ...
    expect((await a.fetch(await signed(dave, { method: 'GET' }))).status).toBe(200);
    a.h.clock.advanceMinutes(3);
    b.h.clock.advanceMinutes(3);
    expect((await a.fetch(await signed(dave, { method: 'GET' }))).status).toBe(200);
    // ... and gone after it.
    a.h.clock.advanceMinutes(3);
    b.h.clock.advanceMinutes(3);
    const gone = await a.fetch(await signed(dave, { method: 'GET' }));
    expect(gone.status).toBe(403);
    expect(await reasonIn(gone)).toBe('not_org_member');
  });

  it("only calls the delegated API on the grantor's own server", async () => {
    await grant();
    const remote = await received();
    const point = (apiUrl: string) =>
      b.h.database.sqlite
        .prepare('UPDATE ap_remote_grants SET api_url = ? WHERE id = ?')
        .run(apiUrl, remote.id);
    for (const apiUrl of [
      `http://internal.test/api/federated/posts/${postId}`,
      'http://169.254.169.254/latest/meta-data',
      `${A}/api/instance/plugins`,
      `${A}/api/federated/posts/${postId}/../../../instance`,
      `http://user:pw@a.test/api/federated/posts/${postId}`,
      'not a url',
    ]) {
      point(apiUrl);
      wire.length = 0;
      expect(await reasonOf(read(remote.id)), apiUrl).toBe('remote_address_refused');
      expect(wire, apiUrl).toEqual([]);
    }

    // A redirect is an error, not somewhere to go next.
    point(`${A}/api/federated/posts/${postId}`);
    intercept = (request) =>
      request.url.includes('/api/federated/')
        ? new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } })
        : null;
    wire.length = 0;
    expect(await reasonOf(read(remote.id))).toBe('remote_redirect');
    expect(wire.filter((line) => line.includes('169.254'))).toEqual([]);
    intercept = null;
    expect((await read(remote.id)).revision.title).toBe('Hello');
  });

  it('does not store a grant whose API is elsewhere', async () => {
    // A's grant document lies about where its API is.
    const original = a.runtime.syndication.grantDocument.bind(a.runtime.syndication);
    a.runtime.syndication.grantDocument = async (id) => {
      const doc = await original(id);
      return doc && { ...doc, api: 'http://10.0.0.5/api/federated/posts/x' };
    };
    await grant();
    expect(await b.runtime.syndication.remoteGrants(bob)).toEqual([]);
  });

  it('lets the org give a grant back', async () => {
    const created = await grant();
    const remote = await received();
    await b.runtime.syndication.returnGrant(bob, remote.id);
    expect((await a.h.services.delegation.getGrant(created.id))?.revokedAt).not.toBeNull();
    expect((await a.runtime.syndication.overview(alice, postId)).grants[0]!.state).toBe('revoked');
  });

  it('needs the same software, a group and the approve capability to grant', async () => {
    expect(
      await reasonOf(
        a.runtime.syndication.grant(alice, postId, {
          org: bobUri,
          operations: ['edit'],
          expiresInDays: 7,
        }),
      ),
    ).toBe('not_a_group');
    const mallory = a.h.addUser('mallory');
    expect(
      await reasonOf(
        a.runtime.syndication.grant(mallory, postId, {
          org: orgUri,
          operations: ['edit'],
          expiresInDays: 7,
        }),
      ),
    ).toBe('forbidden');
  });

  it('serves the same flow over the plugin API', async () => {
    const res = await a.api(`/posts/${postId}/grants`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ org: orgUri, operations: ['edit'], expiresInDays: 14 }),
    });
    expect(res.status).toBe(201);
    const list = await b.api(`/remote-grants?blogId=${orgBlogId}`, { user: 'bob' });
    const { grants } = (await list.json()) as { grants: Array<{ id: string }> };
    const id = grants[0]!.id;
    expect((await b.api(`/remote-grants/${id}`, { user: 'carol' })).status).toBe(403);
    const opened = await b.api(`/remote-grants/${id}`, { user: 'bob' });
    const { remote } = (await opened.json()) as { remote: Remote };
    const stale = await b.api(`/remote-grants/${id}/draft`, {
      method: 'PUT',
      user: 'bob',
      body: JSON.stringify({ baseRevisionId: 'nope', title: 'X' }),
    });
    expect(stale.status).toBe(409);
    const saved = await b.api(`/remote-grants/${id}/draft`, {
      method: 'PUT',
      user: 'bob',
      body: JSON.stringify({ baseRevisionId: remote.revision.id, title: 'Via API' }),
    });
    expect(saved.status).toBe(200);
    expect((await headOf()).title).toBe('Via API');
    const overview = await a.api(`/posts/${postId}/syndication`, { user: 'alice' });
    expect(((await overview.json()) as { grants: unknown[] }).grants).toHaveLength(1);
  });

  it('exposes MCP tools for agents of org members', async () => {
    await grant();
    const tool = (name: string) => b.h.services.agentTools.get(name)!;
    const ctx = (blogIds: string[]) => ({
      principal: b.h.agent('bob') as never,
      grant: { userId: 'bob', clientId: 'test-agent', blogIds, scopes: [] },
      services: b.h.services,
      origin: B,
      assertBlog(blogId: string) {
        if (!blogIds.includes(blogId)) throw new DomainError('forbidden', 'blog not granted');
      },
      checkQuota: async () => {},
    });
    const listed = (await tool('list_remote_grants').handler({} as never, ctx([orgBlogId]))) as {
      grants: Array<{ grant_id: string; operations: string[] }>;
    };
    expect(listed.grants).toHaveLength(1);
    const id = listed.grants[0]!.grant_id;
    // A connection that was not given the org's blog sees and reaches nothing.
    expect(
      ((await tool('list_remote_grants').handler({} as never, ctx([]))) as { grants: unknown[] })
        .grants,
    ).toEqual([]);
    await expect(
      tool('get_remote_post').handler({ grant_id: id } as never, ctx([])),
    ).rejects.toBeInstanceOf(DomainError);

    const post = (await tool('get_remote_post').handler(
      { grant_id: id } as never,
      ctx([orgBlogId]),
    )) as { post: { head_revision_id: string }; revision: { body_md: string } };
    expect(post.revision.body_md).toContain('first version');
    const updated = (await tool('update_remote_draft').handler(
      { grant_id: id, base_revision_id: post.post.head_revision_id, title: 'By agent' } as never,
      ctx([orgBlogId]),
    )) as { created: boolean };
    expect(updated.created).toBe(true);
    expect(await headOf()).toMatchObject({ title: 'By agent', authorActorUri: bobUri });
  });
});

describe('safeRemoteUrl', () => {
  const grantor = 'https://author.example/users/alice';
  const api = (host: string, scheme = 'https') => `${scheme}://${host}/api/federated/posts/p1`;
  const check = (apiUrl: string, by = grantor, allowPrivate = false) =>
    safeRemoteUrl(apiUrl, by, '/draft', { allowPrivate });

  it('refuses private, loopback and link-local addresses', async () => {
    for (const host of [
      '127.0.0.1',
      '127.8.9.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.1',
      '169.254.169.254',
      '0.0.0.0',
      '[::1]',
      '[fc00::1]',
      '[fd12:3456::1]',
      '[fe80::1]',
      'localhost',
    ]) {
      const url = api(host);
      const by = `https://${host}/users/alice`;
      expect(await reasonOf(check(url, by)), host).toBe('remote_address_refused');
    }
  });

  it('refuses plain http, other origins and other paths', async () => {
    expect(await reasonOf(check(api('8.8.8.8', 'http'), 'http://8.8.8.8/users/a'))).toBe(
      'remote_address_refused',
    );
    expect(await reasonOf(check(api('8.8.8.8'), grantor))).toBe('remote_address_refused');
    expect(await reasonOf(check('https://8.8.8.8/admin', 'https://8.8.8.8/users/a'))).toBe(
      'remote_address_refused',
    );
    expect(
      await reasonOf(
        safeRemoteUrl(api('8.8.8.8'), 'https://8.8.8.8/users/a', '/../../x', {
          allowPrivate: false,
        }),
      ),
    ).toBe('remote_address_refused');
  });

  it('accepts a public https API on the grantor origin', async () => {
    const url = await check(api('8.8.8.8'), 'https://8.8.8.8/users/a');
    expect(url.href).toBe('https://8.8.8.8/api/federated/posts/p1/draft');
  });

  it('allows private peers only with the development switch, still on one origin', async () => {
    const local = api('127.0.0.1:3000', 'http');
    const url = await check(local, 'http://127.0.0.1:3000/users/a', true);
    expect(url.href).toBe('http://127.0.0.1:3000/api/federated/posts/p1/draft');
    expect(await reasonOf(check(local, 'http://127.0.0.1:3001/users/a', true))).toBe(
      'remote_address_refused',
    );
  });
});
