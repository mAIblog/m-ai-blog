import { isDomainError, isReservedSlug, type Principal } from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createHarness, createTestApp, type Harness } from './testing.ts';

let h: Harness;
let alice: Principal;
let blogId: string;

beforeEach(async () => {
  h = createHarness();
  alice = h.addUser('alice');
  blogId = (
    await h.services.blogs.createUserBlog(alice, {
      handle: 'alice',
      displayName: 'Alice',
      title: 'Blog',
    })
  ).blog.id;
});

afterEach(() => {
  h.database.close();
});

const reasonOf = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    if (isDomainError(error)) return error.details?.reason ?? error.code;
    throw error;
  }
  return 'ok';
};

describe('reserved slugs', () => {
  it('knows the paths that live under /@handle/', () => {
    for (const slug of ['remote', 'revisions', 'diff', 'feed', 'feed.xml', 'Followers']) {
      expect(isReservedSlug(slug)).toBe(true);
    }
    expect(isReservedSlug('remote-work')).toBe(false);
  });

  it('refuses them when a post is created or renamed', async () => {
    const create = (slug: string) =>
      reasonOf(() =>
        h.services.posts.createDraft(alice, { blogId, slug, title: 't', bodyMd: 'b' }),
      );
    expect(await create('revisions')).toBe('slug_reserved');
    expect(await create('remote')).toBe('slug_reserved');
    expect(await create('remote-work')).toBe('ok');

    const { post, revision } = await h.services.posts.createDraft(alice, {
      blogId,
      title: 't',
      bodyMd: 'b',
    });
    expect(
      await reasonOf(() =>
        h.services.posts.updateDraft(alice, post.id, { baseRevisionId: revision.id, slug: 'diff' }),
      ),
    ).toBe('slug_reserved');
    expect((await h.services.context.repo.getPost(post.id))?.slug).toBe(post.slug);
  });

  it('leaves existing posts with such a slug editable', async () => {
    const { post, revision } = await h.services.posts.createDraft(alice, {
      blogId,
      slug: 'old',
      title: 't',
      bodyMd: 'b',
    });
    await h.services.context.repo.updatePost(post.id, { slug: 'feed' });
    const updated = await h.services.posts.updateDraft(alice, post.id, {
      baseRevisionId: revision.id,
      bodyMd: 'changed',
    });
    expect(updated.created).toBe(true);
    expect(updated.post.slug).toBe('feed');
  });

  it('answers 400 slug_reserved over the API', async () => {
    const { request } = createTestApp(h);
    const res = await request('/api/posts', {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ blogId, title: 't', bodyMd: 'b', slug: 'remote' }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { details?: { reason?: string } }).details?.reason).toBe(
      'slug_reserved',
    );
  });
});
