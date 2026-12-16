import {
  DomainError,
  LIKE_REACTION,
  OTHER_REACTION,
  REACTION_HOURLY_LIMIT,
  remoteReactionKey,
  type Principal,
} from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createHarness, createTestApp, type Harness } from './testing.ts';

let h: Harness;
let alice: Principal;
let bob: Principal;

beforeEach(() => {
  h = createHarness();
  h.addUser('root', 'admin');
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

async function draft(principal: Principal, blogId: string, slug: string) {
  return h.services.posts.createDraft(principal, {
    blogId,
    slug,
    title: `Title ${slug}`,
    bodyMd: 'body\n',
  });
}

async function publishPost(principal: Principal, blogId: string, slug: string) {
  const { post, revision } = await draft(principal, blogId, slug);
  await h.services.posts.requestReview(principal, post.id, { revisionId: revision.id });
  await h.services.posts.approve(principal, post.id, { revisionId: revision.id });
  return post;
}

const countsOf = (summary: { reactions: Array<{ emoji: string; count: number }> }) =>
  Object.fromEntries(summary.reactions.filter((r) => r.count > 0).map((r) => [r.emoji, r.count]));

describe('remoteReactionKey', () => {
  it('maps remote reactions onto the fixed set', () => {
    expect(remoteReactionKey(null, 'like')).toBe(LIKE_REACTION);
    expect(remoteReactionKey('', 'like')).toBe('❤️');
    expect(remoteReactionKey('👍', 'emoji_react')).toBe('👍');
    // Skin tones and variation selectors do not make another reaction.
    expect(remoteReactionKey('👍🏽', 'like')).toBe('👍');
    expect(remoteReactionKey('❤', 'emoji_react')).toBe('❤️');
    expect(remoteReactionKey(' 🎉 ', 'emoji_react')).toBe('🎉');
  });

  it('counts custom and other emoji as "other" and ignores empty EmojiReacts', () => {
    expect(remoteReactionKey(':blobcat:', 'like')).toBe(OTHER_REACTION);
    expect(remoteReactionKey(':blobcat@remote.example:', 'emoji_react')).toBe(OTHER_REACTION);
    expect(remoteReactionKey('🍣', 'emoji_react')).toBe(OTHER_REACTION);
    expect(remoteReactionKey('x'.repeat(100), 'emoji_react')).toBe(OTHER_REACTION);
    expect(remoteReactionKey('  ', 'emoji_react')).toBeNull();
  });
});

describe('ReactionService', () => {
  it('adds and removes one reaction per user, post and emoji', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const post = await publishPost(alice, blog.id, 'hello');
    const reactions = h.services.reactions;

    await reactions.setReaction(bob, post.id, '👍', true);
    // Adding twice (a double click, a retry) keeps one.
    let summary = await reactions.setReaction(bob, post.id, '👍', true);
    await reactions.setReaction(alice, post.id, '👍', true);
    summary = await reactions.setReaction(bob, post.id, '🎉', true);
    expect(countsOf(summary)).toEqual({ '👍': 2, '🎉': 1 });
    expect(summary.reactions.filter((r) => r.reacted).map((r) => r.emoji)).toEqual(['👍', '🎉']);
    expect(summary.total).toBe(3);

    summary = await reactions.setReaction(bob, post.id, '👍', false);
    expect(countsOf(summary)).toEqual({ '👍': 1, '🎉': 1 });
    // Removing what is not there is fine.
    await reactions.setReaction(bob, post.id, '👍', false);

    // Anonymous viewers get the same counts, without anyone's choices.
    const anonymous = await reactions.summary(post.id);
    expect(countsOf(anonymous)).toEqual({ '👍': 1, '🎉': 1 });
    expect(anonymous.reactions.some((r) => r.reacted)).toBe(false);
    expect(anonymous.boosts).toBeNull();
  });

  it('only takes the fixed emoji, on published posts, from web sessions', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const post = await publishPost(alice, blog.id, 'hello');
    const { post: unpublished } = await draft(alice, blog.id, 'draft');
    const reactions = h.services.reactions;

    expect(await reasonOf(reactions.setReaction(bob, post.id, '🍣', true))).toBe(
      'unknown_reaction',
    );
    expect(await reasonOf(reactions.setReaction(bob, unpublished.id, '👍', true))).toBe(
      'not_found',
    );
    expect(await reasonOf(reactions.summary(unpublished.id))).toBe('not_found');
    expect(await reasonOf(reactions.setReaction(h.agent('bob'), post.id, '👍', true))).toBe(
      'session_required',
    );
  });

  it('can be turned off per blog by its managers (audited, web session only)', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const post = await publishPost(alice, blog.id, 'hello');
    const reactions = h.services.reactions;
    await reactions.setReaction(bob, post.id, '😄', true);

    expect(await reasonOf(reactions.updateBlogSettings(bob, blog.id, { enabled: false }))).toBe(
      'forbidden',
    );
    expect(
      await reasonOf(reactions.updateBlogSettings(h.agent('alice'), blog.id, { enabled: false })),
    ).toBe('session_required');
    expect(await reactions.updateBlogSettings(alice, blog.id, { enabled: false })).toEqual({
      enabled: false,
    });

    const off = await reactions.summary(post.id, 'bob');
    expect(off).toMatchObject({ enabled: false, reactions: [], total: 0 });
    expect(await reasonOf(reactions.setReaction(bob, post.id, '👍', true))).toBe(
      'reactions_disabled',
    );
    expect(await reactions.remoteTarget(post.id)).toBeNull();
    const audits = h.database.sqlite
      .prepare("SELECT metadata FROM audit_log WHERE action = 'reactions.update'")
      .all() as Array<{ metadata: string }>;
    expect(audits.map((a) => JSON.parse(a.metadata))).toEqual([{ enabled: false }]);

    // Turning it back on shows what was kept.
    await reactions.updateBlogSettings(alice, blog.id, { enabled: true });
    expect(countsOf(await reactions.summary(post.id))).toEqual({ '😄': 1 });
    expect(await reactions.remoteTarget(post.id)).toMatchObject({ postId: post.id });
  });

  it('limits how many reactions a user adds per hour', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const perPost = 5;
    const posts = [];
    for (let i = 0; i <= REACTION_HOURLY_LIMIT / perPost; i++) {
      posts.push(await publishPost(alice, blog.id, `p${i}`));
    }
    const emojis = ['👍', '❤️', '🎉', '😄', '🤔'] as const;
    for (let i = 0; i < REACTION_HOURLY_LIMIT; i++) {
      await h.services.reactions.setReaction(
        bob,
        posts[Math.floor(i / perPost)]!.id,
        emojis[i % perPost]!,
        true,
      );
    }
    const last = posts.at(-1)!;
    expect(await reasonOf(h.services.reactions.setReaction(bob, last.id, '👍', true))).toBe(
      'reaction_limit',
    );
    // Others are not affected, and the window moves on.
    await h.services.reactions.setReaction(alice, last.id, '👍', true);
    h.clock.advanceMinutes(61);
    await h.services.reactions.setReaction(bob, last.id, '👍', true);
  });

  it('counts every add, so adding and removing in a loop still reaches the limit', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const post = await publishPost(alice, blog.id, 'hello');
    const reactions = h.services.reactions;
    for (let i = 0; i < REACTION_HOURLY_LIMIT; i++) {
      await reactions.setReaction(bob, post.id, '👍', true);
      await reactions.setReaction(bob, post.id, '👍', false);
    }
    // Only one reaction ever existed at a time, but the hourly budget is spent.
    expect(await reasonOf(reactions.setReaction(bob, post.id, '👍', true))).toBe('reaction_limit');
    expect(await reasonOf(reactions.setReaction(bob, post.id, '🎉', true))).toBe('reaction_limit');
    // Removing is never limited.
    await reactions.setReaction(bob, post.id, '👍', false);
    expect((await reactions.summary(post.id)).total).toBe(0);
    h.clock.advanceMinutes(61);
    const summary = await reactions.setReaction(bob, post.id, '👍', true);
    expect(summary.total).toBe(1);
  });

  it("removes a user's reactions when the account is deleted", async () => {
    const { blog } = await blogOf(alice, 'alice');
    const post = await publishPost(alice, blog.id, 'hello');
    await h.services.reactions.setReaction(bob, post.id, '👍', true);
    await h.services.reactions.setReaction(alice, post.id, '👍', true);

    await h.services.accounts.deleteAccount(bob, { confirmation: 'bob@example.test' });
    expect(countsOf(await h.services.reactions.summary(post.id))).toEqual({ '👍': 1 });
    const left = h.database.sqlite
      .prepare('SELECT count(*) AS n FROM post_reactions WHERE user_id = ?')
      .get('bob') as { n: number };
    expect(left.n).toBe(0);
  });
});

describe('reaction routes', () => {
  it('shows counts to everyone and changes reactions only from a web session', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const post = await publishPost(alice, blog.id, 'hello');
    const { request } = createTestApp(h);
    const path = `/api/reactions/posts/${post.id}`;
    const body = JSON.stringify({ emoji: '🎉', reacted: true });

    expect((await request(path, { method: 'PUT', body })).status).toBe(401);
    expect((await request(path, { method: 'PUT', body, user: 'bob', agent: 'x' })).status).toBe(
      403,
    );
    const crossSite = await request(path, {
      method: 'PUT',
      body,
      user: 'bob',
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(crossSite.status).toBe(403);
    const bad = await request(path, {
      method: 'PUT',
      body: JSON.stringify({ emoji: ':custom:', reacted: true }),
      user: 'bob',
    });
    expect(bad.status).toBe(400);

    const ok = await request(path, { method: 'PUT', body, user: 'bob' });
    expect(ok.status).toBe(200);
    expect(countsOf(await ok.json())).toEqual({ '🎉': 1 });

    const anonymous = await request(path);
    expect(anonymous.status).toBe(200);
    const summary = (await anonymous.json()) as { reactions: Array<{ reacted: boolean }> };
    expect(summary.reactions.some((r) => r.reacted)).toBe(false);
    // Never a list of who reacted.
    expect(JSON.stringify(summary)).not.toContain('bob');

    const mine = (await (await request(path, { user: 'bob' })).json()) as {
      reactions: Array<{ emoji: string; reacted: boolean }>;
    };
    expect(mine.reactions.find((r) => r.emoji === '🎉')?.reacted).toBe(true);
  });

  it('lets blog managers read and change the switch', async () => {
    const { blog } = await blogOf(alice, 'alice');
    const { request } = createTestApp(h);
    const path = `/api/blogs/${blog.id}/reactions`;
    expect(await (await request(path, { user: 'alice' })).json()).toEqual({ enabled: true });
    expect((await request(path, { user: 'bob' })).status).toBe(404);
    const body = JSON.stringify({ enabled: false });
    expect((await request(path, { method: 'PUT', body, user: 'bob' })).status).toBe(403);
    expect((await request(path, { method: 'PUT', body, user: 'alice', agent: 'x' })).status).toBe(
      403,
    );
    const saved = await request(path, { method: 'PUT', body, user: 'alice' });
    expect(await saved.json()).toEqual({ enabled: false });
  });
});
