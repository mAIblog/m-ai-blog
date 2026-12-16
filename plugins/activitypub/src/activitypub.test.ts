import type { Federation } from '@fedify/fedify';
import { createFederation, createInboxContext } from '@fedify/testing';
import {
  Accept,
  type Activity,
  Announce,
  Article,
  Create,
  Delete,
  EmojiReact,
  Follow,
  Like,
  Person,
  Reject,
  Tombstone,
  Undo,
  Update,
} from '@fedify/vocab';
import { MAIBLOG_VERSION, type Principal } from '@m-ai-blog/core';
import type { PluginContext, PluginRuntime } from '@m-ai-blog/plugin-sdk';
import { sqlitePluginDatabase } from '@m-ai-blog/plugin-sdk/testing';
import { attachPlugins, createApp, type ServerEnv } from '@m-ai-blog/server';
import { createHarness, type Harness } from '@m-ai-blog/server/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { registerFederation } from './federation.ts';
import { activityPub } from './index.ts';
import { matchesBlockList } from './remote.ts';
import { ApRuntime, RETRACT_JOB, setApRuntime, UPDATE_JOB } from './runtime.ts';
import type { ApSettings } from './settings.ts';
import { ApStore } from './store.ts';
import type { ApData } from './types.ts';

const ORIGIN = 'https://blog.example';
const REMOTE = 'https://remote.example/users/carol';

let h: Harness;
let alice: Principal;
let bob: Principal;
let plugins: PluginRuntime;
let ctx: PluginContext<ApSettings>;

async function setup() {
  h = createHarness();
  alice = h.addUser('alice');
  bob = h.addUser('bob');
  plugins = attachPlugins(h.services, {
    plugins: [activityPub],
    db: sqlitePluginDatabase(h.database.sqlite),
    origin: ORIGIN,
  });
  await plugins.ready();
  ctx = plugins.context(activityPub) as PluginContext<ApSettings>;
}

/** Replaces Fedify with @fedify/testing's mock federation (no network, sent activities recorded). */
function mockFederation() {
  const data: ApData = { plugin: ctx, store: new ApStore(ctx.db) };
  const federation = createFederation<ApData>({ contextData: data, origin: ORIGIN });
  registerFederation(federation);
  const runtime = new ApRuntime(ctx, federation as unknown as Federation<ApData>);
  setApRuntime(ctx, runtime);

  // The mock's own receiveActivity() hands listeners a context without URI routing;
  // this one borrows the routing of a regular mock context on our origin.
  const receive = async (
    activity: Activity,
    lookupObject?: (id: URL | string) => Promise<unknown>,
  ) => {
    const base = federation.createContext(new URL(ORIGIN), data);
    const inbox = createInboxContext<ApData>({
      data,
      federation: federation as unknown as Federation<ApData>,
      url: new URL(ORIGIN),
      getActorUri: (identifier) => base.getActorUri(identifier),
      getObjectUri: (cls, values) => base.getObjectUri(cls, values),
      getFollowersUri: (identifier) => base.getFollowersUri(identifier),
      getInboxUri: ((identifier?: string) =>
        identifier === undefined ? base.getInboxUri() : base.getInboxUri(identifier)) as never,
      // The mock only routes actor URIs.
      parseUri: ((uri: URL | null) => {
        const id =
          uri?.origin === ORIGIN ? /^\/ap\/articles\/([^/]+)$/.exec(uri.pathname)?.[1] : undefined;
        return id
          ? { type: 'object', class: Article, typeId: Article.typeId, values: { id } }
          : base.parseUri(uri);
      }) as never,
      sendActivity: ((...args: Parameters<typeof base.sendActivity>) =>
        base.sendActivity(...args)) as never,
      lookupNodeInfo: (async () => undefined) as never,
      ...(lookupObject && { lookupObject: lookupObject as never }),
    });
    const listeners = (
      federation as unknown as {
        inboxListeners: Map<string, Array<(c: typeof inbox, a: Activity) => Promise<void>>>;
      }
    ).inboxListeners.get(activity.constructor.name);
    for (const listener of listeners ?? []) await listener(inbox, activity);
  };
  return { federation, runtime, store: data.store, receive };
}

const blogOf = (principal: Principal, handle: string) =>
  h.services.blogs.createUserBlog(principal, {
    handle,
    displayName: handle,
    title: `${handle}'s blog`,
  });

async function approveAndPublish(principal: Principal, postId: string, revisionId: string) {
  await h.services.posts.requestReview(principal, postId, { revisionId });
  const approved = await h.services.posts.approve(principal, postId, { revisionId });
  h.clock.advanceMinutes(10);
  await h.services.posts.executeFederate({ postId });
  return approved.publish!;
}

async function publishPost(principal: Principal, blogId: string, slug: string, title: string) {
  const { post, revision } = await h.services.posts.createDraft(principal, {
    blogId,
    slug,
    title,
    bodyMd: 'first version\n',
  });
  await approveAndPublish(principal, post.id, revision.id);
  return { post, revision };
}

async function revise(principal: Principal, postId: string, title: string) {
  const current = await h.services.posts.getPost(principal, postId);
  const next = await h.services.posts.updateDraft(principal, postId, {
    baseRevisionId: current.revision.id,
    title,
    bodyMd: `${title} body\n`,
  });
  // Already delivered: the new revision is published on approval and sent as an Update.
  await h.services.posts.requestReview(principal, postId, { revisionId: next.revision.id });
  await h.services.posts.approve(principal, postId, { revisionId: next.revision.id });
  return next.revision;
}

const carol = () =>
  new Person({
    id: new URL(REMOTE),
    preferredUsername: 'carol',
    name: 'Carol',
    inbox: new URL(`${REMOTE}/inbox`),
  });

const pluginJobs = () =>
  h.jobs.sent.flatMap((s) => (s.message.type === 'plugin.job' ? [{ ...s, job: s.message }] : []));

beforeEach(setup);
afterEach(() => h.database.close());

describe('block list', () => {
  it('matches hosts, subdomains and exact actor URIs', () => {
    const actor = new URL('https://social.bad.example/users/x');
    expect(matchesBlockList(actor, ['bad.example'])).toBe(true);
    expect(matchesBlockList(actor, ['https://social.bad.example/users/x'])).toBe(true);
    expect(matchesBlockList(actor, ['good.example', ''])).toBe(false);
    expect(matchesBlockList(new URL('https://notbad.example/u'), ['bad.example'])).toBe(false);
  });

  it('is not bypassed by ports, a trailing dot, letter case or IDN spelling', () => {
    const blocked = ['evil.example'];
    for (const uri of [
      'https://evil.example./users/x',
      'https://EVIL.example:443/users/x',
      'https://evil.example:8443/users/x',
      'https://Sub.Evil.Example.:8443/users/x',
    ]) {
      expect(matchesBlockList(new URL(uri), blocked), uri).toBe(true);
    }
    // Entries are normalized the same way as actor URIs.
    for (const entry of [
      'evil.example.',
      'EVIL.example:443',
      ' *.Evil.Example ',
      'evil.example/path',
    ]) {
      expect(matchesBlockList(new URL('https://evil.example/users/x'), [entry]), entry).toBe(true);
    }
    // IDN: unicode and punycode spellings are the same host, on either side.
    const idn = new URL('https://bücher.example/users/x');
    expect(idn.hostname).toBe('xn--bcher-kva.example');
    expect(matchesBlockList(idn, ['bücher.example'])).toBe(true);
    expect(matchesBlockList(idn, ['XN--BCHER-KVA.example.'])).toBe(true);
    expect(matchesBlockList(new URL('https://xn--bcher-kva.example./u'), ['BÜCHER.example'])).toBe(
      true,
    );
    expect(matchesBlockList(new URL('https://bucher.example/u'), ['bücher.example'])).toBe(false);

    // Full actor URIs: same normalization, other accounts of the host stay allowed.
    const entry = ['https://Social.Example.:443/users/Mallory'];
    expect(matchesBlockList(new URL('https://social.example/users/Mallory'), entry)).toBe(true);
    expect(matchesBlockList(new URL('https://social.example/users/alice'), entry)).toBe(false);
    // Garbage entries match nothing.
    expect(matchesBlockList(new URL('https://ok.example/u'), ['http://', '::', ' '])).toBe(false);
  });
});

describe('outgoing activities', () => {
  it('delivers Create(Article) to followers when a post is published', async () => {
    const { federation } = mockFederation();
    const { blog, actor } = await blogOf(alice, 'alice');
    const { post } = await publishPost(alice, blog.id, 'hello', 'Hello');

    expect(federation.sentActivities).toHaveLength(1);
    const create = federation.sentActivities[0]!.activity;
    expect(create).toBeInstanceOf(Create);
    expect(create.actorId?.href).toBe(`${ORIGIN}/users/${actor.id}`);
    const article = await (create as Create).getObject();
    expect(article).toBeInstanceOf(Article);
    expect(article?.id?.href).toBe(`${ORIGIN}/ap/articles/${post.id}`);
    expect(article?.name?.toString()).toBe('Hello');
    expect(article?.content?.toString()).toContain('first version');
    expect(article?.url instanceof URL ? article.url.href : null).toBe(`${ORIGIN}/@alice/hello`);
    expect(article?.attributionId?.href).toBe(`${ORIGIN}/users/${actor.id}`);
    const json = (await article!.toJsonLd()) as { preview?: { type?: string; content?: string } };
    expect(json.preview?.type).toBe('Note');
    expect(json.preview?.content).toContain('Hello');
  });

  it('debounces updates and delivers only the last version', async () => {
    const { federation, runtime } = mockFederation();
    const { blog } = await blogOf(alice, 'alice');
    const { post } = await publishPost(alice, blog.id, 'hello', 'Hello');
    federation.reset();

    await revise(alice, post.id, 'Second');
    await revise(alice, post.id, 'Third');
    expect(federation.sentActivities).toHaveLength(0);
    const jobs = pluginJobs();
    expect(jobs.map((j) => [j.job.job, j.delaySeconds])).toEqual([
      [UPDATE_JOB, 180],
      [UPDATE_JOB, 180],
    ]);

    // The first job fires while the window of the second update is still open.
    h.clock.advanceMinutes(1);
    await plugins.runJob(jobs[0]!.job);
    expect(federation.sentActivities).toHaveLength(0);
    expect(await runtime.flushUpdate(post.id)).toBe('waiting');

    h.clock.advanceMinutes(3);
    await plugins.runJob(jobs[1]!.job);
    expect(federation.sentActivities).toHaveLength(1);
    const update = federation.sentActivities[0]!.activity;
    expect(update).toBeInstanceOf(Update);
    const article = await (update as Update).getObject();
    expect(article?.name?.toString()).toBe('Third');
    expect((article as Article).updated).not.toBeNull();
    // Nothing left to send.
    expect(await runtime.flushUpdate(post.id)).toBe('nothing');
  });

  it('sends updates right away when the debounce is 0', async () => {
    const { federation } = mockFederation();
    await plugins.update('activitypub', { settings: { updateDebounceSeconds: 0 } });
    const { blog } = await blogOf(alice, 'alice');
    const { post } = await publishPost(alice, blog.id, 'hello', 'Hello');
    federation.reset();
    await revise(alice, post.id, 'Second');
    expect(federation.sentActivities.map((s) => s.activity.constructor)).toEqual([Update]);
  });

  it('delivers Delete(Tombstone) when a post is unpublished', async () => {
    const { federation } = mockFederation();
    const { blog } = await blogOf(alice, 'alice');
    const { post } = await publishPost(alice, blog.id, 'hello', 'Hello');
    federation.reset();
    await h.services.posts.unpublish(alice, post.id);
    expect(federation.sentActivities).toHaveLength(1);
    const del = federation.sentActivities[0]!.activity as Delete;
    expect(del).toBeInstanceOf(Delete);
    const tombstone = await del.getObject();
    expect(tombstone).toBeInstanceOf(Tombstone);
    expect(tombstone?.id?.href).toBe(`${ORIGIN}/ap/articles/${post.id}`);
  });

  it('waits for the grace period and sends one Create with the latest revision', async () => {
    const { federation } = mockFederation();
    const { blog } = await blogOf(alice, 'alice');
    const { post, revision } = await h.services.posts.createDraft(alice, {
      blogId: blog.id,
      slug: 'hello',
      title: 'Hello',
      bodyMd: 'first version\n',
    });
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    await h.services.posts.approve(alice, post.id, { revisionId: revision.id });
    // On the site now; nothing went out.
    expect((await h.services.public.getPost('alice', 'hello')).title).toBe('Hello');
    expect(federation.sentActivities).toHaveLength(0);

    h.clock.advanceMinutes(4);
    await revise(alice, post.id, 'Hello, revised');
    expect(federation.sentActivities).toHaveLength(0);
    expect(pluginJobs()).toEqual([]);

    h.clock.advanceMinutes(6);
    await h.services.posts.executeFederate({ postId: post.id });
    expect(federation.sentActivities.map((s) => s.activity.constructor)).toEqual([Create]);
    const article = await (federation.sentActivities[0]!.activity as Create).getObject();
    expect(article?.name?.toString()).toBe('Hello, revised');
  });

  it('sends nothing for a post unpublished or withheld before delivery', async () => {
    const { federation } = mockFederation();
    const { blog } = await blogOf(alice, 'alice');
    const draftOf = (slug: string) =>
      h.services.posts.createDraft(alice, { blogId: blog.id, slug, title: slug, bodyMd: 'x\n' });
    const approve = async (postId: string, revisionId: string) => {
      await h.services.posts.requestReview(alice, postId, { revisionId });
      await h.services.posts.approve(alice, postId, { revisionId });
    };

    const gone = await draftOf('gone');
    await approve(gone.post.id, gone.revision.id);
    await h.services.posts.unpublish(alice, gone.post.id);

    const held = await draftOf('held');
    await approve(held.post.id, held.revision.id);
    await h.services.posts.withholdDelivery(alice, held.post.id);
    h.clock.advanceMinutes(10);
    await h.services.posts.executeFederate({ postId: gone.post.id });
    await h.services.posts.executeFederate({ postId: held.post.id });
    // No Create, and no Delete for something nobody received.
    expect(federation.sentActivities).toHaveLength(0);

    // 配信する: the withheld post goes out as a Create.
    await h.services.posts.deliverNow(alice, held.post.id);
    expect(federation.sentActivities.map((s) => s.activity.constructor)).toEqual([Create]);
  });

  it('stays silent while the plugin is disabled', async () => {
    const { federation } = mockFederation();
    await plugins.update('activitypub', { enabled: false });
    const { blog } = await blogOf(alice, 'alice');
    await publishPost(alice, blog.id, 'hello', 'Hello');
    expect(federation.sentActivities).toHaveLength(0);
    expect(h.services.follows.federationEnabled).toBe(true);
    await expect(
      h.services.follows.followRemote(alice, '@carol@remote.example'),
    ).rejects.toMatchObject({ details: { reason: 'federation_disabled' } });
  });
});

describe('inbox', () => {
  const followOf = (actorId: string, id = 'https://remote.example/follows/1') =>
    new Follow({ id: new URL(id), actor: carol(), object: new URL(`${ORIGIN}/users/${actorId}`) });

  it('accepts a Follow automatically and counts the follower', async () => {
    const { federation, store, receive } = mockFederation();
    const { blog, actor } = await blogOf(alice, 'alice');
    await receive(followOf(actor.id));

    const followers = await store.listFollowers(actor.id);
    expect(followers.map((f) => [f.uri, f.status, f.handle])).toEqual([
      [REMOTE, 'accepted', 'carol'],
    ]);
    expect(federation.sentActivities.map((s) => s.activity.constructor)).toEqual([Accept]);
    expect((await h.services.follows.followState(null, blog.id)).followerCount).toBe(1);

    const notices = await h.services.notifications.list(alice);
    expect(notices.items.map((n) => [n.kind, n.data?.followerHandle])).toEqual([
      ['follow', '@carol@remote.example'],
    ]);
    const listed = await h.services.follows.listFollowers(alice);
    expect(listed[0]?.remote.map((r) => r.actor.handle)).toEqual(['carol']);

    // Undo(Follow) removes the follower again.
    await receive(
      new Undo({
        id: new URL('https://remote.example/undos/1'),
        actor: new URL(REMOTE),
        object: followOf(actor.id),
      }),
    );
    expect(await store.countFollowers(actor.id)).toBe(0);
  });

  it('ignores a late Undo of an older Follow', async () => {
    const { store, receive } = mockFederation();
    const { actor } = await blogOf(alice, 'alice');
    // Unfollow + follow again: the new Follow overtakes the Undo of the first one.
    await receive(followOf(actor.id, 'https://remote.example/follows/1'));
    await receive(followOf(actor.id, 'https://remote.example/follows/2'));
    await receive(
      new Undo({
        id: new URL('https://remote.example/undos/1'),
        actor: new URL(REMOTE),
        object: followOf(actor.id, 'https://remote.example/follows/1'),
      }),
    );
    expect(await store.countFollowers(actor.id)).toBe(1);
    await receive(
      new Undo({
        id: new URL('https://remote.example/undos/2'),
        actor: new URL(REMOTE),
        object: followOf(actor.id, 'https://remote.example/follows/2'),
      }),
    );
    expect(await store.countFollowers(actor.id)).toBe(0);
  });

  it('keeps follow requests pending when the blog approves followers manually', async () => {
    const { federation, runtime, store, receive } = mockFederation();
    const { actor } = await blogOf(alice, 'alice');
    await store.setBlogSettings(actor.id, { manuallyApprovesFollowers: true, blocked: [] });
    await receive(followOf(actor.id));
    expect(federation.sentActivities).toHaveLength(0);
    const [pending] = await store.listFollowers(actor.id);
    expect(pending?.status).toBe('pending');
    expect(await store.countFollowers(actor.id)).toBe(0);

    await runtime.approveFollower(pending!.id);
    expect(federation.sentActivities.map((s) => s.activity.constructor)).toEqual([Accept]);
    expect(await store.countFollowers(actor.id)).toBe(1);
  });

  it('ignores follows from hosts the instance blocks (no answer is sent there)', async () => {
    const { federation, store, receive } = mockFederation();
    const { actor } = await blogOf(alice, 'alice');
    await plugins.update('activitypub', { settings: { blockedHosts: ['remote.example'] } });
    await receive(followOf(actor.id));
    expect(await store.listFollowers(actor.id)).toEqual([]);
    expect(federation.sentActivities).toEqual([]);
  });

  it('rejects follows that the blog blocks', async () => {
    const { federation, store, receive } = mockFederation();
    const { actor } = await blogOf(alice, 'alice');
    await store.setBlogSettings(actor.id, { manuallyApprovesFollowers: false, blocked: [REMOTE] });
    await receive(followOf(actor.id));
    expect(await store.listFollowers(actor.id)).toEqual([]);
    expect(federation.sentActivities.map((s) => s.activity.constructor)).toEqual([Reject]);
  });

  it('stores articles of followed actors, sanitized, and applies Update / Delete', async () => {
    const { receive } = mockFederation();
    await blogOf(bob, 'bob');
    const follow = await h.services.follows.followRemote(bob, REMOTE).catch(() => null);
    // The mock federation cannot look up remote actors; register the follow directly.
    expect(follow).toBeNull();
    const repo = h.services.context.repo;
    const remote = await repo.upsertRemoteActor({
      uri: REMOTE,
      handle: 'carol',
      host: 'remote.example',
      type: 'Person',
      displayName: 'Carol',
      url: null,
      inboxUrl: `${REMOTE}/inbox`,
      sharedInboxUrl: null,
      softwareName: 'maiblog',
      fetchedAt: new Date(),
    });
    const pending = await repo.insertFollow({
      followerUserId: 'bob',
      localBlogId: null,
      remoteActorId: remote.id,
      status: 'pending',
      activityUri: null,
    });

    // Accept of the Follow sent from here.
    await receive(
      new Accept({
        id: new URL('https://remote.example/accepts/1'),
        actor: new URL(REMOTE),
        object: new URL(`${ORIGIN}/ap/follows/${pending.id}`),
      }),
    );
    expect((await repo.getFollow(pending.id))?.status).toBe('accepted');

    const article = (title: string, content: string) =>
      new Article({
        id: new URL('https://remote.example/ap/articles/1'),
        attribution: new URL(REMOTE),
        name: title,
        content,
        summary: '<p>short <b>summary</b></p>',
        url: new URL('https://remote.example/@carol/hello'),
      });
    await receive(
      new Create({
        id: new URL('https://remote.example/ap/articles/1#create'),
        actor: new URL(REMOTE),
        object: article(
          'Remote hello',
          '<p>Hi<script>alert(1)</script> <a href="javascript:x">x</a></p>',
        ),
      }),
    );
    let timeline = await h.services.follows.timeline(bob);
    expect(timeline).toHaveLength(1);
    expect(timeline[0]).toMatchObject({
      source: 'remote',
      activityType: 'Create',
      title: 'Remote hello',
      summary: 'short summary',
      url: 'https://remote.example/@carol/hello',
    });
    expect(timeline[0]?.contentHtml).toContain('Hi');
    expect(timeline[0]?.contentHtml).not.toContain('<script');
    expect(timeline[0]?.contentHtml).not.toContain('javascript:');
    // alice does not follow carol
    expect(await h.services.follows.timeline(alice)).toEqual([]);

    await receive(
      new Update({
        id: new URL('https://remote.example/ap/articles/1#update-2'),
        actor: new URL(REMOTE),
        object: article('Remote hello (edited)', '<p>Edited</p>'),
      }),
    );
    timeline = await h.services.follows.timeline(bob);
    expect(timeline).toHaveLength(1);
    expect(timeline[0]).toMatchObject({ activityType: 'Update', title: 'Remote hello (edited)' });

    // A Delete from another origin must not remove it.
    await receive(
      new Delete({
        id: new URL('https://evil.example/deletes/1'),
        actor: new URL('https://evil.example/users/mallory'),
        object: new URL('https://remote.example/ap/articles/1'),
      }),
    );
    expect(await h.services.follows.timeline(bob)).toHaveLength(1);
    await receive(
      new Delete({
        id: new URL('https://remote.example/ap/articles/1#delete'),
        actor: new URL(REMOTE),
        object: new Tombstone({ id: new URL('https://remote.example/ap/articles/1') }),
      }),
    );
    expect(await h.services.follows.timeline(bob)).toEqual([]);
  });

  /** bob follows a remote actor (follow already accepted). */
  async function bobFollows(uri: string, handle: string) {
    const repo = h.services.context.repo;
    const remote = await repo.upsertRemoteActor({
      uri,
      handle,
      host: new URL(uri).host,
      type: 'Person',
      displayName: handle,
      url: null,
      inboxUrl: `${uri}/inbox`,
      sharedInboxUrl: null,
      softwareName: null,
      fetchedAt: new Date(),
    });
    await repo.insertFollow({
      followerUserId: 'bob',
      localBlogId: null,
      remoteActorId: remote.id,
      status: 'accepted',
      activityUri: null,
    });
    return remote;
  }

  const DAVE = 'https://remote.example/users/dave';
  const ARTICLE = 'https://remote.example/ap/articles/1';
  const remoteArticle = (author: string, title: string, id = ARTICLE) =>
    new Article({
      id: new URL(id),
      attribution: new URL(author),
      name: title,
      content: `<p>${title}</p>`,
    });
  const titles = async () => (await h.services.follows.timeline(bob)).map((item) => item.title);

  it('does not let an actor publish, overwrite or delete in the name of another', async () => {
    const { receive } = mockFederation();
    await blogOf(bob, 'bob');
    // bob follows both carol and dave, who live on the same server.
    await bobFollows(REMOTE, 'carol');
    await bobFollows(DAVE, 'dave');

    // dave sends an article that claims carol as its author: dropped.
    await receive(
      new Create({
        id: new URL('https://remote.example/activities/1'),
        actor: new URL(DAVE),
        object: remoteArticle(REMOTE, 'Forged'),
      }),
    );
    expect(await titles()).toEqual([]);

    // An object hosted elsewhere than its claimed author: dropped as well.
    await receive(
      new Create({
        id: new URL('https://remote.example/activities/2'),
        actor: new URL(DAVE),
        object: remoteArticle(DAVE, 'Elsewhere', 'https://other.example/notes/1'),
      }),
    );
    expect(await titles()).toEqual([]);

    await receive(
      new Create({
        id: new URL('https://remote.example/activities/3'),
        actor: new URL(REMOTE),
        object: remoteArticle(REMOTE, 'Original'),
      }),
    );
    expect(await titles()).toEqual(['Original']);

    // dave reuses the id of carol's article for his own object: carol's copy stays.
    for (const Type of [Create, Update]) {
      await receive(
        new Type({
          id: new URL(`https://remote.example/activities/4-${Type.name}`),
          actor: new URL(DAVE),
          object: remoteArticle(DAVE, 'Defaced'),
        }),
      );
    }
    // ...and an Update that keeps carol as the author is not his to send either.
    await receive(
      new Update({
        id: new URL('https://remote.example/activities/5'),
        actor: new URL(DAVE),
        object: remoteArticle(REMOTE, 'Defaced'),
      }),
    );
    expect(await titles()).toEqual(['Original']);

    // Same server, different account: dave cannot delete it.
    await receive(
      new Delete({
        id: new URL('https://remote.example/activities/6'),
        actor: new URL(DAVE),
        object: new Tombstone({ id: new URL(ARTICLE) }),
      }),
    );
    expect(await titles()).toEqual(['Original']);

    // The author still can update and delete.
    await receive(
      new Update({
        id: new URL('https://remote.example/activities/7'),
        actor: new URL(REMOTE),
        object: remoteArticle(REMOTE, 'Revised'),
      }),
    );
    expect(await titles()).toEqual(['Revised']);
    await receive(
      new Delete({
        id: new URL('https://remote.example/activities/8'),
        actor: new URL(REMOTE),
        object: new URL(ARTICLE),
      }),
    );
    expect(await titles()).toEqual([]);
  });

  it('stores a boost from the fetched original, not from what the booster embedded', async () => {
    const { receive } = mockFederation();
    await blogOf(bob, 'bob');
    await bobFollows(DAVE, 'dave');
    const original = 'https://third.example/ap/articles/9';
    const author = 'https://third.example/users/erin';
    const lookups: string[] = [];
    const served = new Map<string, Article>([
      [original, remoteArticle(author, 'Real text', original)],
      // Served under an id other than the one asked for.
      ['https://third.example/alias', remoteArticle(author, 'Alias', original)],
      // Hosted on one server, attributed to an account of another.
      [
        'https://third.example/ap/articles/10',
        remoteArticle(REMOTE, 'Misattributed', 'https://third.example/ap/articles/10'),
      ],
    ]);
    const lookup = async (id: URL | string) => {
      lookups.push(String(id));
      return served.get(String(id)) ?? null;
    };
    const boost = (n: number, object: Article | URL) =>
      new Announce({
        id: new URL(`https://remote.example/boosts/${n}`),
        actor: new URL(DAVE),
        object,
      });

    // The embedded copy says something else than the original: the original wins.
    await receive(boost(1, remoteArticle(author, 'Tampered', original)), lookup);
    expect(lookups).toEqual([original]);
    let timeline = await h.services.follows.timeline(bob);
    expect(timeline.map((i) => [i.title, i.activityType])).toEqual([['Real text', 'Announce']]);

    await receive(boost(2, new URL('https://third.example/alias')), lookup);
    await receive(boost(3, new URL('https://third.example/ap/articles/10')), lookup);
    await receive(boost(4, new URL('https://third.example/missing')), lookup);
    expect(await titles()).toEqual(['Real text']);

    // Undo(Announce) takes the boost out of the timeline again.
    await receive(
      new Undo({
        id: new URL('https://remote.example/undos/9'),
        actor: new URL(DAVE),
        object: boost(1, new URL(original)),
      }),
    );
    timeline = await h.services.follows.timeline(bob);
    expect(timeline).toEqual([]);
  });

  describe('authors and boosters', () => {
    const ERIN = 'https://third.example/users/erin';
    const ERIN_ARTICLE = 'https://third.example/ap/articles/9';
    const signedBy = (actor: string, Type: typeof Create | typeof Update, object: Article, n = 1) =>
      new Type({
        id: new URL(`${new URL(actor).origin}/activities/${Type.name}-${n}`),
        actor: new URL(actor),
        object,
      });
    const boostBy = (actor: string, object: string, n = 1) =>
      new Announce({
        id: new URL(`${new URL(actor).origin}/boosts/${n}`),
        actor: new URL(actor),
        object: new URL(object),
      });
    const rows = async () =>
      (await h.services.context.repo.listInboxItems('bob', 50)).map((row) => ({
        title: row.title,
        type: row.activityType,
        author: row.authorUri,
      }));
    /** What the origin servers answer when an object is fetched by id. */
    const origin = (objects: Article[]) => {
      const lookups: string[] = [];
      const lookup = async (id: URL | string) => {
        lookups.push(String(id));
        return objects.find((o) => o.id?.href === String(id)) ?? null;
      };
      return { lookup, lookups };
    };

    it("lets the author update and delete copies that arrived through someone's boost", async () => {
      const { receive } = mockFederation();
      await blogOf(bob, 'bob');
      // bob follows the booster only, not the author.
      await bobFollows(DAVE, 'dave');
      const { lookup } = origin([remoteArticle(ERIN, 'First', ERIN_ARTICLE)]);
      await receive(boostBy(DAVE, ERIN_ARTICLE), lookup);
      expect(await rows()).toEqual([{ title: 'First', type: 'Announce', author: ERIN }]);

      // The booster is not the author: he can neither rewrite nor delete the original.
      await receive(signedBy(DAVE, Update, remoteArticle(ERIN, 'Rewritten', ERIN_ARTICLE)), lookup);
      await receive(
        new Delete({
          id: new URL('https://remote.example/activities/del'),
          actor: new URL(DAVE),
          object: new URL(ERIN_ARTICLE),
        }),
        lookup,
      );
      // Neither can another account of the author's server.
      await receive(
        new Delete({
          id: new URL('https://third.example/activities/del-mallory'),
          actor: new URL('https://third.example/users/mallory'),
          object: new URL(ERIN_ARTICLE),
        }),
        lookup,
      );
      expect(await rows()).toEqual([{ title: 'First', type: 'Announce', author: ERIN }]);

      // The author's Update reaches the boosted copy, which stays a boost by dave.
      await receive(signedBy(ERIN, Update, remoteArticle(ERIN, 'Second', ERIN_ARTICLE)), lookup);
      expect(await rows()).toEqual([{ title: 'Second', type: 'Announce', author: ERIN }]);
      const [item] = await h.services.follows.timeline(bob);
      expect(item?.author.handle).toBe('dave');

      // The author's Delete removes it, although bob never followed the author.
      await receive(
        new Delete({
          id: new URL('https://third.example/activities/del-erin'),
          actor: new URL(ERIN),
          object: new Tombstone({ id: new URL(ERIN_ARTICLE) }),
        }),
        lookup,
      );
      expect(await rows()).toEqual([]);
    });

    it('lets the author delete copies stored before authors were recorded', async () => {
      const { receive } = mockFederation();
      await blogOf(bob, 'bob');
      await bobFollows(REMOTE, 'carol');
      await bobFollows(DAVE, 'dave');
      await receive(signedBy(REMOTE, Create, remoteArticle(REMOTE, 'Old row')));
      h.database.sqlite.exec('UPDATE inbox_items SET author_uri = NULL');
      expect(await rows()).toEqual([{ title: 'Old row', type: 'Create', author: null }]);

      const del = (actor: string) =>
        new Delete({
          id: new URL(`${actor}/deletes/1`),
          actor: new URL(actor),
          object: new URL(ARTICLE),
        });
      // Not by another account of the same server...
      await receive(del(DAVE));
      expect(await rows()).toHaveLength(1);
      // ...only by the actor that delivered it.
      await receive(del(REMOTE));
      expect(await rows()).toEqual([]);
    });

    it('does not let a boost carry blocked content past the block list', async () => {
      const { receive } = mockFederation();
      await blogOf(bob, 'bob');
      await bobFollows(DAVE, 'dave');
      const elsewhere = 'https://fourth.example/ap/articles/1';
      const { lookup, lookups } = origin([
        remoteArticle(ERIN, 'Blocked host', ERIN_ARTICLE),
        remoteArticle('https://fourth.example/users/frank', 'Blocked author', elsewhere),
      ]);

      // The host of the object is blocked: it is not even fetched.
      await plugins.update('activitypub', { settings: { blockedHosts: ['THIRD.example.'] } });
      await receive(boostBy(DAVE, ERIN_ARTICLE, 1), lookup);
      expect(lookups).toEqual([]);
      expect(await rows()).toEqual([]);

      // Only the author is blocked (by actor URI): fetched, then dropped.
      await plugins.update('activitypub', {
        settings: { blockedHosts: ['https://fourth.example/users/frank'] },
      });
      await receive(boostBy(DAVE, elsewhere, 2), lookup);
      expect(lookups).toEqual([elsewhere]);
      expect(await rows()).toEqual([]);

      // Unblocked again, the same boost is stored.
      await plugins.update('activitypub', { settings: { blockedHosts: [] } });
      await receive(boostBy(DAVE, elsewhere, 3), lookup);
      expect((await rows()).map((r) => r.title)).toEqual(['Blocked author']);
    });

    it("replaces a boosted copy with the author's own delivery, never the other way round", async () => {
      const { receive } = mockFederation();
      await blogOf(bob, 'bob');
      await bobFollows(DAVE, 'dave');
      await bobFollows(ERIN, 'erin');
      const served = [remoteArticle(ERIN, 'As fetched', ERIN_ARTICLE)];
      const { lookup } = origin(served);

      // The boost arrives first.
      await receive(boostBy(DAVE, ERIN_ARTICLE, 1), lookup);
      expect(await rows()).toEqual([{ title: 'As fetched', type: 'Announce', author: ERIN }]);

      // The author's own Create takes the row over.
      await receive(signedBy(ERIN, Create, remoteArticle(ERIN, 'By erin', ERIN_ARTICLE)), lookup);
      expect(await rows()).toEqual([{ title: 'By erin', type: 'Create', author: ERIN }]);
      expect((await h.services.follows.timeline(bob))[0]?.author.handle).toBe('erin');

      // Another boost (even of newer content) does not replace the author's delivery,
      // and undoing a boost does not remove it.
      served[0] = remoteArticle(ERIN, 'Fetched later', ERIN_ARTICLE);
      await receive(boostBy(DAVE, ERIN_ARTICLE, 2), lookup);
      await receive(
        new Undo({
          id: new URL('https://remote.example/undos/2'),
          actor: new URL(DAVE),
          object: boostBy(DAVE, ERIN_ARTICLE, 2),
        }),
        lookup,
      );
      expect(await rows()).toEqual([{ title: 'By erin', type: 'Create', author: ERIN }]);
    });

    it('lets the real author in when someone on the same server claimed the id first', async () => {
      const { receive } = mockFederation();
      await blogOf(bob, 'bob');
      await bobFollows(REMOTE, 'carol');
      await bobFollows(DAVE, 'dave');
      // The server of both accounts says the article is carol's.
      const { lookup, lookups } = origin([remoteArticle(REMOTE, 'Real', ARTICLE)]);

      // dave sends his own object under the id of carol's article before she does.
      await receive(signedBy(DAVE, Create, remoteArticle(DAVE, 'Squatted')), lookup);
      expect(await rows()).toEqual([{ title: 'Squatted', type: 'Create', author: DAVE }]);
      expect(lookups).toEqual([]);

      // carol's delivery conflicts; the origin is asked and settles it in her favour.
      await receive(signedBy(REMOTE, Create, remoteArticle(REMOTE, 'Real')), lookup);
      expect(lookups).toEqual([ARTICLE]);
      expect(await rows()).toEqual([{ title: 'Real', type: 'Create', author: REMOTE }]);

      // dave trying again loses: the origin does not name him.
      await receive(signedBy(DAVE, Update, remoteArticle(DAVE, 'Squatted again'), 2), lookup);
      expect(await rows()).toEqual([{ title: 'Real', type: 'Create', author: REMOTE }]);
      // ...and he cannot delete it.
      await receive(
        new Delete({
          id: new URL('https://remote.example/activities/del-2'),
          actor: new URL(DAVE),
          object: new URL(ARTICLE),
        }),
        lookup,
      );
      expect((await rows()).map((r) => r.title)).toEqual(['Real']);
    });
  });

  it('only counts likes and boosts of local articles', async () => {
    const { store, receive } = mockFederation();
    const { blog } = await blogOf(alice, 'alice');
    const { post } = await publishPost(alice, blog.id, 'hello', 'Hello');
    const object = new URL(`${ORIGIN}/ap/articles/${post.id}`);
    const like = new Like({
      id: new URL('https://remote.example/likes/1'),
      actor: new URL(REMOTE),
      object,
    });
    await receive(like);
    await receive(like);
    await receive(
      new Announce({
        id: new URL('https://remote.example/boosts/1'),
        actor: new URL(REMOTE),
        object,
      }),
    );
    expect(await store.countReactions(post.id)).toEqual({ like: 1, announce: 1 });

    await receive(
      new Undo({
        id: new URL('https://remote.example/undos/2'),
        actor: new URL(REMOTE),
        object: like,
      }),
    );
    expect(await store.countReactions(post.id)).toEqual({ like: 0, announce: 1 });
  });

  it('counts emoji reactions with local ones and takes them back on Undo', async () => {
    const { store, receive } = mockFederation();
    const { blog } = await blogOf(alice, 'alice');
    const { post } = await publishPost(alice, blog.id, 'hello', 'Hello');
    const object = new URL(`${ORIGIN}/ap/articles/${post.id}`);
    const react = (
      n: number,
      actor: string,
      content: string | null,
      type: typeof EmojiReact | typeof Like = EmojiReact,
    ) =>
      new type({
        id: new URL(`https://${new URL(actor).host}/reactions/${n}`),
        actor: new URL(actor),
        object,
        ...(content !== null && { content }),
      });
    const DAVE = 'https://remote.example/users/dave';
    const ERIN = 'https://other.example/users/erin';

    // Misskey sends its reaction as a Like with the emoji in content.
    await receive(react(1, REMOTE, '🎉', Like));
    await receive(react(2, DAVE, '👍🏽'));
    // Custom emoji count as "other"; an EmojiReact without content counts as nothing.
    const custom = react(3, ERIN, ':blobcat:');
    await receive(custom);
    await receive(react(4, ERIN, null));
    // A plain Like is a heart.
    await receive(react(5, ERIN, null, Like));
    await h.services.reactions.setReaction(bob, post.id, '👍', true);

    expect(await store.countEmojiReactions(post.id)).toEqual({
      '🎉': 1,
      '👍': 1,
      '❤️': 1,
      other: 1,
    });
    const summary = await h.services.reactions.summary(post.id, 'bob');
    expect(Object.fromEntries(summary.reactions.map((r) => [r.emoji, r.count]))).toEqual({
      '👍': 2,
      '❤️': 1,
      '🎉': 1,
      '😄': 0,
      '🤔': 0,
    });
    expect(summary).toMatchObject({ other: 1, total: 5, boosts: 0 });

    await receive(
      new Undo({
        id: new URL('https://other.example/undos/1'),
        actor: new URL(ERIN),
        object: custom,
      }),
    );
    // Someone else cannot take a reaction back.
    await receive(
      new Undo({
        id: new URL('https://remote.example/undos/9'),
        actor: new URL(DAVE),
        object: react(1, REMOTE, '🎉', Like),
      }),
    );
    expect(await store.countEmojiReactions(post.id)).toEqual({ '🎉': 1, '👍': 1, '❤️': 1 });
  });

  it('ignores reactions from blocked senders and to blogs that turned reactions off', async () => {
    const { store, receive } = mockFederation();
    const { blog } = await blogOf(alice, 'alice');
    const { post } = await publishPost(alice, blog.id, 'hello', 'Hello');
    const object = new URL(`${ORIGIN}/ap/articles/${post.id}`);
    const react = (n: number, actor: string) =>
      new EmojiReact({
        id: new URL(`${actor}/reactions/${n}`),
        actor: new URL(actor),
        object,
        content: '😄',
      });
    const repo = h.services.context.repo;
    await repo.insertUserBlock({ userId: 'alice', kind: 'actor', value: REMOTE });
    await repo.insertDomainBlock({
      domain: 'evil.example',
      severity: 'suspend',
      reason: null,
      createdByUserId: 'alice',
    });

    await receive(react(1, REMOTE));
    await receive(react(2, 'https://sub.evil.example/users/mallory'));
    expect(await store.countEmojiReactions(post.id)).toEqual({});

    await h.services.reactions.updateBlogSettings(alice, blog.id, { enabled: false });
    await receive(react(3, 'https://remote.example/users/dave'));
    expect(await store.countEmojiReactions(post.id)).toEqual({});

    await h.services.reactions.updateBlogSettings(alice, blog.id, { enabled: true });
    await receive(react(4, 'https://remote.example/users/dave'));
    expect(await store.countEmojiReactions(post.id)).toEqual({ '😄': 1 });
  });
});

describe('HTTP endpoints (real Fedify)', () => {
  const env = {} as ServerEnv;
  const AP = { accept: 'application/activity+json' };

  function app() {
    return createApp({
      plugins: [activityPub],
      services: () => h.services,
      resolvePrincipal: async (c) => {
        const userId = c.req.header('x-test-user');
        return userId ? { via: 'session', userId } : null;
      },
    });
  }

  it('serves WebFinger, the actor, NodeInfo and the outbox', async () => {
    const { blog, actor } = await blogOf(alice, 'alice');
    await publishPost(alice, blog.id, 'hello', 'Hello');
    const server = app();

    const finger = await server.request(
      `${ORIGIN}/.well-known/webfinger?resource=acct:alice@blog.example`,
      {},
      env,
    );
    expect(finger.status).toBe(200);
    const jrd = (await finger.json()) as { links: Array<{ rel: string; href?: string }> };
    expect(jrd.links.find((l) => l.rel === 'self')?.href).toBe(`${ORIGIN}/users/${actor.id}`);

    const person = await server.request(`${ORIGIN}/users/${actor.id}`, { headers: AP }, env);
    expect(person.status).toBe(200);
    const doc = (await person.json()) as Record<string, unknown>;
    expect(doc).toMatchObject({
      type: 'Person',
      preferredUsername: 'alice',
      inbox: `${ORIGIN}/users/${actor.id}/inbox`,
      url: `${ORIGIN}/@alice`,
    });
    expect((doc.publicKey as { publicKeyPem?: string }).publicKeyPem).toContain('BEGIN PUBLIC KEY');

    const discovery = await server.request(`${ORIGIN}/.well-known/nodeinfo`, {}, env);
    expect(discovery.status).toBe(200);
    const nodeinfo = await server.request(`${ORIGIN}/nodeinfo/2.1`, {}, env);
    expect(((await nodeinfo.json()) as { software: unknown }).software).toEqual({
      name: 'maiblog',
      version: MAIBLOG_VERSION,
      repository: 'https://github.com/mAIblog/m-ai-blog',
      homepage: 'https://maiblog.dev/',
    });

    const outbox = await server.request(`${ORIGIN}/users/${actor.id}/outbox`, { headers: AP }, env);
    expect(((await outbox.json()) as { totalItems: number }).totalItems).toBe(1);
  });

  it('hides posts that are not delivered yet from the outbox, articles and feeds', async () => {
    const { blog, actor } = await blogOf(alice, 'alice');
    await publishPost(alice, blog.id, 'delivered', 'Delivered');
    const { post, revision } = await h.services.posts.createDraft(alice, {
      blogId: blog.id,
      slug: 'waiting',
      title: 'Waiting',
      bodyMd: 'not yet\n',
    });
    await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
    await h.services.posts.approve(alice, post.id, { revisionId: revision.id });
    const server = app();

    const outbox = await server.request(`${ORIGIN}/users/${actor.id}/outbox`, { headers: AP }, env);
    expect(((await outbox.json()) as { totalItems: number }).totalItems).toBe(1);
    const page = await server.request(
      `${ORIGIN}/users/${actor.id}/outbox?cursor=0`,
      { headers: AP },
      env,
    );
    const json = JSON.stringify(await page.json());
    expect(json).toContain(`${ORIGIN}/@alice/delivered`);
    expect(json).not.toContain(post.id);
    expect((await server.request(`${ORIGIN}/@alice/waiting`, { headers: AP }, env)).status).toBe(
      404,
    );
    expect(
      (await server.request(`${ORIGIN}/ap/articles/${post.id}`, { headers: AP }, env)).status,
    ).toBe(404);
    const rss = await h.services.public.blogFeed(ORIGIN, 'alice', 'rss');
    expect(rss).toContain('Delivered');
    expect(rss).not.toContain('Waiting');
    // The HTML page itself is public right away.
    expect((await h.services.public.getPost('alice', 'waiting')).title).toBe('Waiting');

    h.clock.advanceMinutes(10);
    await h.services.posts.executeFederate({ postId: post.id });
    expect((await server.request(`${ORIGIN}/@alice/waiting`, { headers: AP }, env)).status).toBe(
      200,
    );
    expect(await h.services.public.blogFeed(ORIGIN, 'alice', 'rss')).toContain('Waiting');
  });

  it('sends the blog icon and header image as the actor icon and image', async () => {
    const { blog, actor } = await blogOf(alice, 'alice');
    const upload = (name: string) =>
      h.services.assets.uploadDirect(alice, {
        blogId: blog.id,
        filename: name,
        mime: 'image/png',
        body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).buffer,
      });
    const [icon, dark, header] = [
      await upload('i.png'),
      await upload('d.png'),
      await upload('h.png'),
    ];
    const server = app();
    const fetchActor = async () =>
      (await (
        await server.request(`${ORIGIN}/users/${actor.id}`, { headers: AP }, env)
      ).json()) as { icon?: { url: string; mediaType?: string }; image?: { url: string } };

    expect(await fetchActor()).not.toHaveProperty('icon');
    await h.services.site.updateBlogAppearance(alice, blog.id, {
      iconAssetId: icon.id,
      iconDarkAssetId: dark.id,
      headerImageAssetId: header.id,
    });
    const doc = await fetchActor();
    // The dark-mode icon has no ActivityPub counterpart: the regular icon is sent.
    expect(doc.icon).toMatchObject({
      url: `${ORIGIN}/media/${icon.r2Key}`,
      mediaType: 'image/png',
    });
    expect(doc.image).toMatchObject({ url: `${ORIGIN}/media/${header.r2Key}` });

    // Hidden with the rest of the overrides when the admin disallows them.
    await h.services.site.updateSite(h.addUser('admin', 'admin'), {
      allowBlogAppearanceOverride: false,
    });
    const hidden = await fetchActor();
    expect(hidden).not.toHaveProperty('icon');
    expect(hidden).not.toHaveProperty('image');
  });

  it('exposes orgs as Group actors', async () => {
    const { actor } = await h.services.blogs.createOrgBlog(alice, {
      handle: 'team',
      displayName: 'Team',
      title: 'Team blog',
    });
    const res = await app().request(`${ORIGIN}/users/${actor.id}`, { headers: AP }, env);
    expect(((await res.json()) as { type: string }).type).toBe('Group');
  });

  it('answers article and blog URLs with ActivityPub objects on request', async () => {
    const { blog, actor } = await blogOf(alice, 'alice');
    const { post } = await publishPost(alice, blog.id, 'hello', 'Hello');
    const server = app();

    const article = await server.request(`${ORIGIN}/@alice/hello`, { headers: AP }, env);
    expect(article.status).toBe(200);
    expect(article.headers.get('content-type')).toContain('application/activity+json');
    expect(await article.json()).toMatchObject({
      type: 'Article',
      id: `${ORIGIN}/ap/articles/${post.id}`,
      name: 'Hello',
      attributedTo: `${ORIGIN}/users/${actor.id}`,
      url: `${ORIGIN}/@alice/hello`,
    });

    const byId = await server.request(`${ORIGIN}/ap/articles/${post.id}`, { headers: AP }, env);
    expect(((await byId.json()) as { type: string }).type).toBe('Article');

    const profile = await server.request(`${ORIGIN}/@alice`, { headers: AP }, env);
    expect(((await profile.json()) as { type: string }).type).toBe('Person');

    // Browsers and drafts are not answered here (the web frontend renders them).
    const html = await server.request(
      `${ORIGIN}/@alice/hello`,
      { headers: { accept: 'text/html' } },
      env,
    );
    expect(html.status).toBe(404);
    const missing = await server.request(`${ORIGIN}/@alice/nope`, { headers: AP }, env);
    expect(missing.status).toBe(404);
  });

  it('lets blog owners manage federation settings', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const server = app();
    const path = `${ORIGIN}/api/plugins/activitypub/blogs/${blog.id}/settings`;
    expect((await server.request(path, {}, env)).status).toBe(403);
    expect((await server.request(path, { headers: { 'x-test-user': 'bob' } }, env)).status).toBe(
      403,
    );
    const saved = await server.request(
      path,
      {
        method: 'PUT',
        headers: { 'x-test-user': 'alice', 'content-type': 'application/json' },
        body: JSON.stringify({ manuallyApprovesFollowers: true, blocked: ['spam.example'] }),
      },
      env,
    );
    expect(await saved.json()).toEqual({
      manuallyApprovesFollowers: true,
      blocked: ['spam.example'],
      removedFollowers: 0,
    });
  });
});

describe('moderation (design §7.6)', () => {
  const followOf = (actorId: string, id = 'https://remote.example/follows/1') =>
    new Follow({ id: new URL(id), actor: carol(), object: new URL(`${ORIGIN}/users/${actorId}`) });

  const carolRecord = () =>
    h.services.context.repo.upsertRemoteActor({
      uri: REMOTE,
      handle: 'carol',
      host: 'remote.example',
      type: 'Person',
      displayName: 'Carol',
      url: null,
      inboxUrl: `${REMOTE}/inbox`,
      sharedInboxUrl: null,
      softwareName: null,
      fetchedAt: new Date(),
    });

  const remoteArticle = (n: number) =>
    new Create({
      id: new URL(`https://remote.example/ap/articles/${n}#create`),
      actor: new URL(REMOTE),
      object: new Article({
        id: new URL(`https://remote.example/ap/articles/${n}`),
        attribution: new URL(REMOTE),
        name: `Remote ${n}`,
        content: '<p>hi</p>',
      }),
    });

  it('suspending a server removes its followers and follows and sends it nothing', async () => {
    const { federation, store, receive } = mockFederation();
    const admin = h.addUser('root', 'admin');
    const { actor } = await blogOf(alice, 'alice');
    await receive(followOf(actor.id));
    expect(await store.countFollowers(actor.id)).toBe(1);
    const remote = await carolRecord();
    await h.services.context.repo.insertFollow({
      followerUserId: 'bob',
      localBlogId: null,
      remoteActorId: remote.id,
      status: 'accepted',
    });
    await receive(remoteArticle(1));
    expect(await h.services.follows.timeline(bob)).toHaveLength(1);
    federation.reset();

    const result = await h.services.moderation.blockDomain(admin, { domain: 'REMOTE.example.' });
    expect(result).toMatchObject({ removedFollows: 1, removedFollowers: 1 });
    expect(result.block.domain).toBe('remote.example');
    expect(await store.countFollowers(actor.id)).toBe(0);
    expect(await h.services.follows.listFollowing(bob)).toEqual([]);
    expect(await h.services.follows.timeline(bob)).toEqual([]);
    // Suspended: not even an Undo or a Reject goes there.
    expect(federation.sentActivities).toEqual([]);

    // Nothing more is accepted from it: no follow, no posts.
    await receive(followOf(actor.id, 'https://remote.example/follows/2'));
    expect(await store.countFollowers(actor.id)).toBe(0);
    await h.services.context.repo.insertFollow({
      followerUserId: 'bob',
      localBlogId: null,
      remoteActorId: remote.id,
      status: 'accepted',
    });
    await receive(remoteArticle(2));
    expect(await h.services.follows.timeline(bob)).toEqual([]);
    expect(federation.sentActivities).toEqual([]);
  });

  it('drops recipients on suspended servers from every delivery', async () => {
    const { federation, runtime } = mockFederation();
    const admin = h.addUser('root', 'admin');
    const { actor } = await blogOf(alice, 'alice');
    await h.services.moderation.blockDomain(admin, { domain: 'remote.example' });
    const c = runtime.context();
    const note = () =>
      new Create({
        id: new URL(`${ORIGIN}/ap/x/${crypto.randomUUID()}`),
        actor: c.getActorUri(actor.id),
      });
    await c.sendActivity(
      { identifier: actor.id },
      {
        id: new URL('https://sub.remote.example/users/x'),
        inboxId: new URL('https://sub.remote.example/inbox'),
      },
      note(),
    );
    expect(federation.sentActivities).toEqual([]);
    await c.sendActivity(
      { identifier: actor.id },
      [
        { id: new URL(REMOTE), inboxId: new URL(`${REMOTE}/inbox`) },
        { id: new URL('https://ok.example/users/y'), inboxId: new URL('https://ok.example/inbox') },
      ],
      note(),
    );
    expect(federation.sentActivities).toHaveLength(1);
    // Looking up an account there is refused before any request goes out.
    await expect(runtime.port().resolveActor('@carol@remote.example')).rejects.toMatchObject({
      code: 'forbidden',
      details: { reason: 'instance_blocked' },
    });
  });

  it("a user's block removes the follower (with a Reject) and refuses it from then on", async () => {
    const { federation, store, receive } = mockFederation();
    const { actor } = await blogOf(alice, 'alice');
    await receive(followOf(actor.id));
    const remote = await carolRecord();
    federation.reset();

    const block = await h.services.moderation.block(alice, { remoteActorId: remote.id });
    expect(block).toMatchObject({ kind: 'actor', value: REMOTE });
    expect(await store.countFollowers(actor.id)).toBe(0);
    expect(federation.sentActivities.map((s) => s.activity.constructor)).toEqual([Reject]);

    federation.reset();
    await receive(followOf(actor.id, 'https://remote.example/follows/2'));
    expect(await store.countFollowers(actor.id)).toBe(0);
    expect(federation.sentActivities.map((s) => s.activity.constructor)).toEqual([Reject]);

    // Blocks are per user: bob's blog still takes carol's follow.
    const { actor: bobActor } = await blogOf(bob, 'bob');
    await receive(followOf(bobActor.id, 'https://remote.example/follows/3'));
    expect(await store.countFollowers(bobActor.id)).toBe(1);

    // Unblocked, carol can follow again.
    await h.services.moderation.unblock(alice, block.id);
    await receive(followOf(actor.id, 'https://remote.example/follows/4'));
    expect(await store.countFollowers(actor.id)).toBe(1);
  });

  it("hides blocked accounts and servers from the user's timeline", async () => {
    const { receive } = mockFederation();
    const remote = await carolRecord();
    await h.services.context.repo.insertFollow({
      followerUserId: 'bob',
      localBlogId: null,
      remoteActorId: remote.id,
      status: 'accepted',
    });
    await receive(remoteArticle(1));
    expect(await h.services.follows.timeline(bob)).toHaveLength(1);
    await h.services.moderation.block(bob, { target: 'remote.example' });
    expect(await h.services.follows.timeline(bob)).toEqual([]);
    // The block also ended the follow.
    expect(await h.services.follows.listFollowing(bob)).toEqual([]);
  });

  it('removes existing followers that a new blog block list matches', async () => {
    const { store, receive } = mockFederation();
    const { blog, actor } = await blogOf(alice, 'alice');
    await receive(followOf(actor.id));
    const server = createApp({
      plugins: [activityPub],
      services: () => h.services,
      resolvePrincipal: async (c) => {
        const userId = c.req.header('x-test-user');
        return userId ? { via: 'session', userId } : null;
      },
    });
    const saved = await server.request(
      `${ORIGIN}/api/plugins/activitypub/blogs/${blog.id}/settings`,
      {
        method: 'PUT',
        headers: { 'x-test-user': 'alice', 'content-type': 'application/json' },
        body: JSON.stringify({ manuallyApprovesFollowers: false, blocked: ['*.remote.example'] }),
      },
      {} as ServerEnv,
    );
    expect(await saved.json()).toMatchObject({ removedFollowers: 1 });
    expect(await store.countFollowers(actor.id)).toBe(0);
  });

  describe('HTTP (real Fedify)', () => {
    const env = {} as ServerEnv;
    const app = () =>
      createApp({
        plugins: [activityPub],
        services: () => h.services,
        resolvePrincipal: async () => null,
      });
    const activity = (actor: string) =>
      JSON.stringify({
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${actor}/activities/1`,
        type: 'Follow',
        actor,
        object: `${ORIGIN}/users/x`,
      });

    it('turns away inbox deliveries from suspended servers before verifying them', async () => {
      const admin = h.addUser('root', 'admin');
      await h.services.moderation.blockDomain(admin, { domain: 'evil.example' });
      const server = app();
      const post = (headers: Record<string, string>, body: string) =>
        server.request(
          `${ORIGIN}/inbox`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/activity+json', ...headers },
            body,
          },
          env,
        );
      // Signed with a key of the suspended server.
      const signed = await post(
        {
          signature:
            'keyId="https://evil.example/users/m#main-key",algorithm="rsa-sha256",headers="(request-target) host date",signature="eA=="',
        },
        activity('https://ok.example/users/m'),
      );
      expect(signed.status).toBe(403);
      // RFC 9421 form, subdomain.
      const rfc = await post(
        { 'signature-input': 'sig1=("@method");keyid="https://a.evil.example/key";alg="ed25519"' },
        activity('https://ok.example/users/m'),
      );
      expect(rfc.status).toBe(403);
      // The activity claims an actor there (read only from a body of a declared length).
      const claimed = activity('https://evil.example/users/m');
      const length = { 'content-length': String(new TextEncoder().encode(claimed).byteLength) };
      expect((await post(length, claimed)).status).toBe(403);
      // Without a declared length the body is still peeked (up to the limit).
      expect((await post({}, claimed)).status).toBe(403);
      // Others reach Fedify (which wants a signature).
      expect((await post({}, activity('https://ok.example/users/m'))).status).not.toBe(403);
    });

    it('leaves blocked followers out of the followers collection', async () => {
      const { actor } = await blogOf(alice, 'alice');
      const store = new ApStore(ctx.db);
      for (const [uri, host] of [
        [REMOTE, 'remote.example'],
        ['https://ok.example/users/dave', 'ok.example'],
      ] as const) {
        const remote = await h.services.context.repo.upsertRemoteActor({
          uri,
          handle: null,
          host,
          type: 'Person',
          displayName: null,
          url: null,
          inboxUrl: `${uri}/inbox`,
          sharedInboxUrl: null,
          softwareName: null,
          fetchedAt: new Date(),
        });
        await store.upsertFollower({
          actorId: actor.id,
          remoteActorId: remote.id,
          followUri: null,
          status: 'accepted',
        });
      }
      // Set directly (as if the removal had missed it): delivery still skips it.
      await h.services.context.repo.insertUserBlock({
        userId: 'alice',
        kind: 'domain',
        value: 'remote.example',
      });
      const res = await app().request(
        `${ORIGIN}/users/${actor.id}/followers`,
        { headers: { accept: 'application/activity+json' } },
        env,
      );
      const json = (await res.json()) as { orderedItems?: string[]; items?: string[] };
      expect(json.orderedItems ?? json.items).toEqual(['https://ok.example/users/dave']);
    });
  });
});

describe('account deletion', () => {
  /** Runs queued plugin jobs (and the ones they queue) until none is left. */
  async function drainJobs() {
    for (let done = 0; ;) {
      const jobs = pluginJobs().slice(done);
      if (jobs.length === 0) return;
      for (const job of jobs) await plugins.runJob(job.job);
      done += jobs.length;
    }
  }

  it('retracts delivered posts, then the actor, and forgets its followers and keys', async () => {
    const { federation, store, receive } = mockFederation();
    const { blog, actor } = await blogOf(alice, 'alice');
    const { post: first } = await publishPost(alice, blog.id, 'first', 'First');
    const { post: second } = await publishPost(alice, blog.id, 'second', 'Second');
    // Never delivered: nothing to retract.
    await h.services.posts.createDraft(alice, {
      blogId: blog.id,
      slug: 'draft',
      title: 'D',
      bodyMd: 'd',
    });
    await receive(
      new Follow({
        id: new URL(`${REMOTE}#follow`),
        actor: carol(),
        object: new URL(`${ORIGIN}/users/${actor.id}`),
      }),
    );
    expect(await store.countFollowers(actor.id)).toBe(1);
    federation.reset();

    await h.services.accounts.deleteAccount(alice, { confirmation: 'alice' });
    expect(pluginJobs().map((j) => j.job.job)).toEqual([RETRACT_JOB]);
    expect(await store.getDeletedActor(actor.id)).not.toBeNull();
    await drainJobs();

    const sent = federation.sentActivities.map((s) => s.activity as Delete);
    expect(sent.every((a) => a instanceof Delete)).toBe(true);
    expect(sent.map((a) => a.objectId?.href)).toEqual([
      ...[first.id, second.id].toSorted().map((id) => `${ORIGIN}/ap/articles/${id}`),
      `${ORIGIN}/users/${actor.id}`,
    ]);
    expect(sent.at(-1)?.actorId?.href).toBe(`${ORIGIN}/users/${actor.id}`);
    expect(await store.countFollowers(actor.id)).toBe(0);
    expect(await store.getKeys(actor.id)).toEqual([]);
    expect(await store.listRetractions(actor.id, 10)).toEqual([]);
  });

  it('answers 410 Gone for the deleted actor and signs the retraction with its old keys', async () => {
    const env = {} as ServerEnv;
    const server = createApp({
      plugins: [activityPub],
      services: () => h.services,
      resolvePrincipal: async () => null,
    });
    const { blog, actor } = await blogOf(alice, 'alice');
    await publishPost(alice, blog.id, 'hello', 'Hello');
    const AP = { accept: 'application/activity+json' };
    expect((await server.request(`${ORIGIN}/users/${actor.id}`, { headers: AP }, env)).status).toBe(
      200,
    );
    const store = new ApStore(ctx.db);
    expect((await store.getKeys(actor.id)).length).toBeGreaterThan(0);

    await h.services.accounts.deleteAccount(alice, { confirmation: 'alice' });
    // Real Fedify: sending fails without keys, so this checks the deleted actor still has them.
    await drainJobs();
    expect(await store.getKeys(actor.id)).toEqual([]);

    const gone = await server.request(`${ORIGIN}/users/${actor.id}`, { headers: AP }, env);
    expect(gone.status).toBe(410);
    expect(((await gone.json()) as { type: string }).type).toBe('Tombstone');
    const finger = await server.request(
      `${ORIGIN}/.well-known/webfinger?resource=acct:alice@blog.example`,
      {},
      env,
    );
    expect(finger.status).toBe(404);
  });
});
