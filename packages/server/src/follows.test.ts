import {
  DomainError,
  parseFollowTarget,
  type FederationPort,
  type Principal,
  type RemoteActorRecord,
} from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createHarness, createTestApp, type Harness } from './testing.ts';

let h: Harness;
let alice: Principal;
let bob: Principal;

beforeEach(() => {
  h = createHarness();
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

async function publishPost(principal: Principal, blogId: string, slug: string, title: string) {
  const { post, revision } = await h.services.posts.createDraft(principal, {
    blogId,
    slug,
    title,
    bodyMd: 'body\n',
  });
  await h.services.posts.requestReview(principal, post.id, { revisionId: revision.id });
  const approved = await h.services.posts.approve(principal, post.id, { revisionId: revision.id });
  h.clock.advanceMinutes(10);
  await h.services.posts.executeFederate({ postId: post.id });
  return approved.publish!;
}

function fakeFederation(): FederationPort & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    async resolveActor(query): Promise<RemoteActorRecord> {
      return h.services.context.repo.upsertRemoteActor({
        uri: 'https://remote.example/users/carol',
        handle: 'carol',
        host: 'remote.example',
        type: 'Person',
        displayName: `Carol (${query})`,
        url: 'https://remote.example/@carol',
        inboxUrl: 'https://remote.example/users/carol/inbox',
        sharedInboxUrl: null,
        softwareName: 'maiblog',
        fetchedAt: new Date(),
      });
    },
    async sendFollow({ followId }) {
      sent.push(`follow:${followId}`);
      return { activityUri: `https://local.example/ap/follows/${followId}` };
    },
    async sendUnfollow({ activityUri }) {
      sent.push(`undo:${activityUri}`);
    },
    async listFollowers() {
      return [];
    },
    async countFollowers() {
      return 2;
    },
    async listSyndicatedArticles() {
      return [];
    },
    async getSyndicatedArticle() {
      return null;
    },
    async countReactions() {
      return { likes: 0, announces: 0, emojis: {} };
    },
    async removeBlockedFollowers({ localActorId, rule }) {
      sent.push(`remove-followers:${localActorId ?? '*'}:${rule.kind}:${rule.value}`);
      return 0;
    },
  };
}

describe('parseFollowTarget', () => {
  const origin = 'https://blog.example';
  it('treats bare handles and the own host as local', () => {
    expect(parseFollowTarget('alice', origin)).toEqual({ kind: 'local', handle: 'alice' });
    expect(parseFollowTarget('@alice', origin)).toEqual({ kind: 'local', handle: 'alice' });
    expect(parseFollowTarget('@alice@blog.example', origin)).toEqual({
      kind: 'local',
      handle: 'alice',
    });
    expect(parseFollowTarget('https://blog.example/@alice/post', origin)).toEqual({
      kind: 'local',
      handle: 'alice',
    });
  });

  it('keeps other hosts remote', () => {
    expect(parseFollowTarget(' @carol@Remote.Example ', origin)).toEqual({
      kind: 'remote',
      query: '@carol@remote.example',
    });
    expect(parseFollowTarget('https://remote.example/@carol', origin)).toEqual({
      kind: 'remote',
      query: 'https://remote.example/@carol',
    });
    expect(() => parseFollowTarget('carol@', origin)).toThrow(DomainError);
    expect(() => parseFollowTarget('  ', origin)).toThrow(DomainError);
  });
});

describe('FollowService (same instance)', () => {
  it('follows and unfollows a local blog without federation', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const follow = await h.services.follows.followLocal(bob, blog.id);
    expect(follow).toMatchObject({ localBlogId: blog.id, remoteActorId: null, status: 'accepted' });
    // idempotent
    expect((await h.services.follows.followLocal(bob, blog.id)).id).toBe(follow.id);

    expect(await h.services.follows.followState('bob', blog.id)).toEqual({
      following: true,
      followId: follow.id,
      followerCount: 1,
    });
    expect(await h.services.follows.followState(null, blog.id)).toMatchObject({
      following: false,
      followerCount: 1,
    });

    const following = await h.services.follows.listFollowing(bob);
    expect(following).toHaveLength(1);
    expect(following[0]).toMatchObject({ kind: 'local', blog: { handle: 'alice' } });

    const followers = await h.services.follows.listFollowers(alice);
    expect(followers[0]?.local.map((f) => f.userId)).toEqual(['bob']);
    expect(followers[0]?.canManage).toBe(true);

    await h.services.follows.unfollow(bob, follow.id);
    expect(await h.services.follows.listFollowing(bob)).toEqual([]);
  });

  it('notifies the blog owner and fires follow hooks', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const events: string[] = [];
    h.hooks.on('follow:afterCreate', ({ target }) => {
      events.push(`create:${target.kind}`);
    });
    h.hooks.on('follow:afterDelete', ({ target }) => {
      events.push(`delete:${target.kind}`);
    });
    const follow = await h.services.follows.followLocal(bob, blog.id);
    const page = await h.services.notifications.list(alice);
    expect(page.items.map((n) => [n.kind, n.actorUserId, n.blogId])).toEqual([
      ['follow', 'bob', blog.id],
    ]);
    await h.services.follows.unfollow(bob, follow.id);
    expect(events).toEqual(['create:local', 'delete:local']);
  });

  it('rejects following your own blog, agents and foreign unfollows', async () => {
    const { blog } = await blogOf(alice, 'alice');
    expect(await reasonOf(h.services.follows.followLocal(alice, blog.id))).toBe('self_follow');
    expect(await reasonOf(h.services.follows.followLocal(h.agent('bob'), blog.id))).toBe(
      'session_required',
    );
    const follow = await h.services.follows.followLocal(bob, blog.id);
    expect(await reasonOf(h.services.follows.unfollow(alice, follow.id))).toBe('forbidden');
  });

  it('builds the timeline from published posts of followed blogs', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const carol = h.addUser('carol');
    const other = await blogOf(carol, 'carol');
    await publishPost(alice, blog.id, 'first', 'First');
    await publishPost(carol, other.blog.id, 'unrelated', 'Unrelated');
    await h.services.follows.follow(bob, '@alice', 'http://localhost:3000');
    const timeline = await h.services.follows.timeline(bob);
    expect(timeline.map((i) => [i.source, i.title, i.url])).toEqual([
      ['local', 'First', '/@alice/first'],
    ]);
  });
});

describe('FollowService (remote)', () => {
  it('needs a federation provider', async () => {
    await blogOf(bob, 'bob');
    expect(await reasonOf(h.services.follows.followRemote(bob, '@carol@remote.example'))).toBe(
      'federation_disabled',
    );
  });

  it('sends Follow / Undo through the federation port and shows received items', async () => {
    const federation = fakeFederation();
    h.services.context.federation = federation;
    expect(await reasonOf(h.services.follows.followRemote(bob, '@carol@remote.example'))).toBe(
      'actor_required',
    );
    await blogOf(bob, 'bob');
    const follow = await h.services.follows.follow(
      bob,
      '@carol@remote.example',
      'http://localhost:3000',
    );
    expect(follow.status).toBe('pending');
    expect(follow.activityUri).toBe(`https://local.example/ap/follows/${follow.id}`);
    expect(federation.sent).toEqual([`follow:${follow.id}`]);

    const following = await h.services.follows.listFollowing(bob);
    expect(following[0]).toMatchObject({
      kind: 'remote',
      status: 'pending',
      actor: { handle: 'carol', host: 'remote.example', sameSoftware: true },
    });

    await h.services.context.repo.saveAuthoredInboxItem({
      userId: 'bob',
      remoteActorId: follow.remoteActorId,
      authorUri: 'https://remote.example/users/carol',
      activityType: 'Create',
      objectUri: 'https://remote.example/ap/articles/1',
      url: 'https://remote.example/@carol/hello',
      title: 'Hello from afar',
      summary: 'summary',
      contentHtml: '<p>hi</p>',
      publishedAt: new Date('2026-12-01T00:00:00Z'),
    });
    const timeline = await h.services.follows.timeline(bob);
    expect(timeline).toHaveLength(1);
    expect(timeline[0]).toMatchObject({
      source: 'remote',
      title: 'Hello from afar',
      author: { handle: 'carol', host: 'remote.example' },
    });

    await h.services.follows.unfollow(bob, follow.id);
    expect(federation.sent.at(-1)).toBe(`undo:${follow.activityUri}`);
    expect(await h.services.follows.timeline(bob)).toEqual([]);
  });

  it('adds remote followers to the follower count', async () => {
    const { blog } = await blogOf(alice, 'alice');
    h.services.context.federation = fakeFederation();
    await h.services.follows.followLocal(bob, blog.id);
    expect((await h.services.follows.followState(null, blog.id)).followerCount).toBe(3);
  });
});

describe('follow API', () => {
  it('follows by blog id or handle and lists the timeline', async () => {
    const api = createTestApp(h);
    const { blog } = await blogOf(alice, 'alice');
    await publishPost(alice, blog.id, 'first', 'First');

    expect((await api.request('/api/follows')).status).toBe(401);
    const agent = await api.request('/api/follows', { user: 'bob', agent: 'claude' });
    expect(agent.status).toBe(403);

    const created = await api.request('/api/follows', {
      method: 'POST',
      user: 'bob',
      body: JSON.stringify({ target: '@alice' }),
    });
    expect(created.status).toBe(201);
    const { follow } = (await created.json()) as { follow: { id: string } };

    const list = (await (await api.request('/api/follows', { user: 'bob' })).json()) as {
      following: Array<{ kind: string }>;
      federation: boolean;
    };
    expect(list.following.map((f) => f.kind)).toEqual(['local']);
    expect(list.federation).toBe(false);

    const timeline = (await (await api.request('/api/me/timeline', { user: 'bob' })).json()) as {
      items: Array<{ title: string }>;
    };
    expect(timeline.items.map((i) => i.title)).toEqual(['First']);

    const followers = (await (
      await api.request('/api/me/followers', { user: 'alice' })
    ).json()) as { blogs: Array<{ local: Array<{ userId: string }> }> };
    expect(followers.blogs[0]?.local.map((f) => f.userId)).toEqual(['bob']);

    const removed = await api.request(`/api/follows/${follow.id}`, {
      method: 'DELETE',
      user: 'bob',
    });
    expect(removed.status).toBe(204);

    const remote = await api.request('/api/follows', {
      method: 'POST',
      user: 'bob',
      body: JSON.stringify({ target: '@carol@remote.example' }),
    });
    expect(remote.status).toBe(409);
    expect(((await remote.json()) as { details: { reason: string } }).details.reason).toBe(
      'federation_disabled',
    );
  });
});
