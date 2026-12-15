import { describe, expect, it } from 'vite-plus/test';
import { DESIGN_VERSION, imageKey, parseRenderRequest, postPrefix } from './protocol.ts';

const post = {
  id: 'post_1',
  version: 'rev_9',
  theme: 'night',
  card: {
    kind: 'post',
    title: 'タイトル',
    blogName: 'そらの作業ログ',
    handle: '@sora@blog.example',
    date: '2026.12.14',
    emoji: '🤖',
    topics: ['ai', 'writing', 'review', 'agents'],
  },
};

describe('imageKey', () => {
  it('names post images by post, revision, design and theme', () => {
    const request = parseRenderRequest(post);
    expect(request).not.toBeNull();
    expect(imageKey(request!)).toBe(`ogp/post_1/rev_9-${DESIGN_VERSION}-night.png`);
    expect(imageKey(request!).startsWith(postPrefix('post_1'))).toBe(true);
  });

  it('keeps blog images apart from post images', () => {
    const request = parseRenderRequest({
      id: 'blog_1',
      version: 'abc123',
      theme: 'light',
      card: { kind: 'blog', title: 'ブログ', description: null, handle: '@sora', since: null },
    });
    expect(imageKey(request!)).toBe(`ogp/blog/blog_1/abc123-${DESIGN_VERSION}-light.png`);
  });
});

describe('parseRenderRequest', () => {
  it('keeps at most three topics and drops malformed dates', () => {
    const request = parseRenderRequest({ ...post, card: { ...post.card, date: '2026-12-14' } });
    expect(request?.card.kind).toBe('post');
    if (request?.card.kind !== 'post') return;
    expect(request.card.topics).toEqual(['ai', 'writing', 'review']);
    expect(request.card.date).toBeNull();
    expect(request.warm).toBe(false);
  });

  it('falls back to the light theme for an unknown theme', () => {
    expect(parseRenderRequest({ ...post, theme: 'sepia' })?.theme).toBe('light');
  });

  it('rejects ids that could escape the key prefix and cards without a title', () => {
    expect(parseRenderRequest({ ...post, id: '../x' })).toBeNull();
    expect(parseRenderRequest({ ...post, version: 'a/b' })).toBeNull();
    expect(parseRenderRequest({ ...post, card: { ...post.card, title: ' ' } })).toBeNull();
    expect(parseRenderRequest(null)).toBeNull();
  });
});
