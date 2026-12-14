import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createHarness, createTestApp, type Harness } from './testing.ts';

let h: Harness;

beforeEach(() => {
  h = createHarness();
});

afterEach(() => h.database.close());

describe('NotificationService', () => {
  it('skips the actor and duplicates, pages newest first and marks read', async () => {
    const alice = h.addUser('alice');
    h.addUser('bob');
    const sent = await h.services.notifications.notify({
      userIds: ['alice', 'bob', 'bob'],
      kind: 'custom',
      actorUserId: 'bob',
    });
    expect(sent.map((n) => n.userId)).toEqual(['alice']);
    for (let i = 0; i < 3; i++) {
      h.clock.advanceMinutes(1);
      await h.services.notifications.notify({ userIds: ['alice'], kind: 'custom', data: { i } });
    }
    const page = await h.services.notifications.list(alice, { limit: 2 });
    expect(page.items).toHaveLength(2);
    expect(page.unreadCount).toBe(4);
    expect(page.nextBefore).not.toBeNull();
    const rest = await h.services.notifications.list(alice, {
      limit: 2,
      before: new Date(page.nextBefore!),
    });
    expect(rest.items.length).toBeGreaterThan(0);
    expect(new Set([...page.items, ...rest.items].map((n) => n.id)).size).toBe(
      page.items.length + rest.items.length,
    );

    const firstId = page.items[0]!.id;
    expect(await h.services.notifications.markRead(alice, [firstId])).toEqual({ marked: 1 });
    expect(await h.services.notifications.unreadCount(alice)).toBe(3);
    // Another user's ids are ignored.
    const bob = h.addUser('carol');
    expect(await h.services.notifications.markRead(bob, [page.items[1]!.id])).toEqual({
      marked: 0,
    });
    expect(await h.services.notifications.markRead(alice)).toEqual({ marked: 3 });
    expect((await h.services.notifications.list(alice, { unreadOnly: true })).items).toEqual([]);
  });

  it('notifies instance admins', async () => {
    h.addUser('root', 'admin');
    h.addUser('member');
    const sent = await h.services.notifications.notifyInstanceAdmins({
      kind: 'user_pending_approval',
    });
    expect(sent.map((n) => n.userId)).toEqual(['root']);
  });

  it('notifies reviewers on review requests and the author when published', async () => {
    const alice = h.addUser('alice');
    const editor = h.addUser('editor');
    const author = h.addUser('author');
    h.addUser('other');
    const org = await h.services.blogs.createOrgBlog(alice, {
      handle: 'team',
      displayName: 'Team',
      title: 'Team blog',
    });
    await h.services.blogs.addOrgMember(alice, org.blog.id, { userId: 'editor', role: 'editor' });
    await h.services.blogs.addOrgMember(alice, org.blog.id, { userId: 'author', role: 'author' });
    await h.services.blogs.addOrgMember(alice, org.blog.id, { userId: 'other', role: 'author' });
    const { post, revision } = await h.services.posts.createDraft(author, {
      blogId: org.blog.id,
      slug: 'p',
      title: 'Post',
      bodyMd: 'x',
    });
    await h.services.posts.requestReview(author, post.id, { revisionId: revision.id });
    const reviewKinds = async (userId: string) =>
      (await h.services.notifications.list({ via: 'session', userId })).items.map((n) => n.kind);
    expect(await reviewKinds('alice')).toEqual(['review_requested']);
    expect(await reviewKinds('editor')).toEqual(['review_requested']);
    expect(await reviewKinds('author')).toEqual([]);
    expect(await reviewKinds('other')).toEqual([]);

    await h.services.posts.approve(editor, post.id, { revisionId: revision.id });
    h.clock.advanceMinutes(10);
    await h.services.posts.executePublish({ postId: post.id, revisionId: revision.id });
    const authorPage = await h.services.notifications.list(author);
    expect(authorPage.items[0]).toMatchObject({
      kind: 'post_published',
      subjectId: post.id,
      data: { title: 'Post' },
    });
    expect(await reviewKinds('editor')).toEqual(['post_published', 'review_requested']);
  });

  it('notifies the user when their agent requests review', async () => {
    const alice = h.addUser('alice');
    const { blog } = await h.services.blogs.createUserBlog(alice, {
      handle: 'alice',
      displayName: 'A',
      title: 'A',
    });
    const { post, revision } = await h.services.posts.createDraft(h.agent('alice'), {
      blogId: blog.id,
      title: 'T',
      bodyMd: 'x',
    });
    await h.services.posts.requestReview(h.agent('alice'), post.id, { revisionId: revision.id });
    const page = await h.services.notifications.list(alice);
    expect(page.items.map((n) => n.kind)).toEqual(['review_requested']);
    expect(page.items[0]!.data).toMatchObject({ agentClientId: 'test-agent' });
  });
});

describe('/api/notifications', () => {
  it('lists and marks read for the signed-in user only', async () => {
    h.addUser('alice');
    h.addUser('bob');
    await h.services.notifications.notify({ userIds: ['alice'], kind: 'custom' });
    const api = createTestApp(h);
    expect((await api.request('/api/notifications')).status).toBe(401);
    const list = await api.request('/api/notifications?unread=1', { user: 'alice' });
    const body = (await list.json()) as { items: Array<{ id: string }>; unreadCount: number };
    expect(body.unreadCount).toBe(1);
    const bobRead = await api.request('/api/notifications/read', {
      method: 'POST',
      user: 'bob',
      body: JSON.stringify({ ids: [body.items[0]!.id] }),
    });
    expect(await bobRead.json()).toEqual({ marked: 0 });
    const read = await api.request('/api/notifications/read', {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({}),
    });
    expect(await read.json()).toEqual({ marked: 1 });
    const count = await api.request('/api/notifications/unread-count', { user: 'alice' });
    expect(await count.json()).toEqual({ unreadCount: 0 });
  });
});
