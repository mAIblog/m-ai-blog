import { readFileSync } from 'node:fs';
import { sessionPrincipal } from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createMarkdownRenderer } from './renderer.ts';
import { allowSearch, SEARCH_BURST_LIMIT } from './search.ts';
import { createHarness, createTestApp, type Harness } from './testing.ts';

let h: Harness;
let api: ReturnType<typeof createTestApp>;
const alice = sessionPrincipal('alice');

beforeEach(() => {
  h = createHarness();
  h.addUser('alice');
  h.addUser('bob');
  api = createTestApp(h);
});

afterEach(() => h.database.close());

async function createBlog(user: string, handle: string): Promise<string> {
  const res = await api.request('/api/blogs', {
    method: 'POST',
    user,
    body: JSON.stringify({ handle, displayName: handle, title: `${handle} blog` }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { blog: { id: string } }).blog.id;
}

async function draft(
  blogId: string,
  slug: string,
  title: string,
  bodyMd: string,
  topics?: unknown,
  user = alice,
) {
  return h.services.posts.createDraft(user, {
    blogId,
    slug,
    title,
    bodyMd,
    ...(topics !== undefined && { frontmatter: { topics } }),
  });
}

/** Approves the head (site publish) without delivering. */
async function publish(postId: string, revisionId: string, user = alice) {
  await h.services.posts.requestReview(user, postId, { revisionId });
  await h.services.posts.approve(user, postId, { revisionId });
}

async function deliver(postId: string) {
  h.clock.advanceMinutes(10);
  await h.services.posts.executeFederate({ postId });
}

async function delivered(
  blogId: string,
  slug: string,
  title: string,
  body: string,
  topics?: unknown,
  user = alice,
) {
  const { post, revision } = await draft(blogId, slug, title, body, topics, user);
  await publish(post.id, revision.id, user);
  await deliver(post.id);
  return post.id;
}

const slugsOf = async (q: string) => {
  const result = await h.services.search.search(q);
  if (!result.ok) throw new Error(result.reason);
  return result.items.map((i) => i.slug);
};

const topicSlugs = async (topic: string, handle?: string) =>
  (await h.services.search.topicPosts(topic, handle ? { handle } : {})).items.map((i) => i.slug);

describe('site search', () => {
  it('finds delivered posts by title and body, every word, ASCII case-insensitive', async () => {
    const blogId = await createBlog('alice', 'alice');
    await delivered(blogId, 'workers', 'Cloudflare Workers 入門', 'D1 と R2 を使う');
    await delivered(blogId, 'waku', 'Waku のルーティング', 'React Server Components を Workers で');
    expect(await slugsOf('workers')).toEqual(['workers', 'waku']); // title hit first
    expect(await slugsOf('WORKERS react')).toEqual(['waku']);
    // One- and two-character words (Japanese included) work as substrings.
    expect(await slugsOf('入門')).toEqual(['workers']);
    expect(await slugsOf('D1')).toEqual(['workers']);
    expect(await slugsOf('存在しない語')).toEqual([]);
  });

  it('treats LIKE wildcards literally', async () => {
    const blogId = await createBlog('alice', 'alice');
    await delivered(blogId, 'pct', '100% 解説', 'body');
    await delivered(blogId, 'plain', '1000 解説', 'body_text');
    expect(await slugsOf('100%')).toEqual(['pct']);
    expect(await slugsOf('%')).toEqual(['pct']);
    expect(await slugsOf('_')).toEqual(['plain']);
  });

  it('never shows drafts, posts in the grace period, withheld, unpublished or deleted posts', async () => {
    const blogId = await createBlog('alice', 'alice');
    await draft(blogId, 'draft', 'secret draft', 'secret');
    const grace = await draft(blogId, 'grace', 'secret grace', 'secret');
    await publish(grace.post.id, grace.revision.id);
    const withheld = await draft(blogId, 'withheld', 'secret withheld', 'secret');
    await publish(withheld.post.id, withheld.revision.id);
    await h.services.posts.withholdDelivery(alice, withheld.post.id);
    expect(await slugsOf('secret')).toEqual([]);

    // Delivery after the grace period indexes the post.
    await deliver(grace.post.id);
    expect(await slugsOf('secret')).toEqual(['grace']);

    // Unpublishing and deleting remove it again.
    await h.services.posts.unpublish(alice, grace.post.id);
    expect(await slugsOf('secret')).toEqual([]);
    const gone = await delivered(blogId, 'gone', 'secret gone', 'secret');
    expect(await slugsOf('secret')).toEqual(['gone']);
    await h.services.posts.deletePost(alice, gone);
    expect(await slugsOf('secret')).toEqual([]);
  });

  it('searches the published revision only, not a newer draft', async () => {
    const blogId = await createBlog('alice', 'alice');
    const postId = await delivered(blogId, 'p', 'Old title', 'old body');
    const head = (await h.services.posts.getPost(alice, postId)).revision;
    await h.services.posts.updateDraft(alice, postId, {
      baseRevisionId: head.id,
      title: 'Unreviewed title',
      bodyMd: 'unreviewed body',
    });
    expect(await slugsOf('unreviewed')).toEqual([]);
    expect(await slugsOf('old')).toEqual(['p']);

    // Approving the new revision switches the index to it (no new grace period once delivered).
    const next = (await h.services.posts.getPost(alice, postId)).revision;
    await publish(postId, next.id);
    expect(await slugsOf('unreviewed')).toEqual(['p']);
    expect(await slugsOf('old')).toEqual([]);
  });

  it('removes the posts of a deleted blog through the foreign keys', async () => {
    const blogId = await createBlog('alice', 'alice');
    await delivered(blogId, 'p', 'cascade', 'x', ['t']);
    h.database.sqlite.prepare('DELETE FROM blogs WHERE id = ?').run(blogId);
    const count = (table: string) =>
      (h.database.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect(count('search_documents')).toBe(0);
    expect(count('post_topics')).toBe(0);
  });

  it('indexes the rendered text, not URLs or other attributes of the Markdown', async () => {
    // The production renderer (raw HTML in Markdown is escaped and shown as text).
    Object.assign(h.services.context, { renderer: createMarkdownRenderer({ highlight: false }) });
    const blogId = await createBlog('alice', 'alice');
    const body = [
      'Visible intro with [a link](https://example.com/hiddenurl).',
      '',
      '![picture](https://example.com/hiddenimage.png)',
      '',
      '```ts',
      'const visiblecode = 1;',
      '```',
    ].join('\n');
    await delivered(blogId, 'p', 'Title', body);
    expect(await slugsOf('hiddenurl')).toEqual([]);
    expect(await slugsOf('hiddenimage')).toEqual([]);
    expect(await slugsOf('example.com')).toEqual([]);
    expect(await slugsOf('a link')).toEqual(['p']);
    expect(await slugsOf('visiblecode')).toEqual(['p']); // code blocks are shown, so indexed
  });

  it('never indexes HTML comments or what the sanitized HTML hides', async () => {
    // Stored HTML that carries a comment, hidden elements and attributes (e.g. from a plugin).
    Object.assign(h.services.context, {
      renderer: {
        async render() {
          return {
            html:
              '<p>Visible intro.</p><!-- hiddencomment draft note -->' +
              '<script>hiddenscript()</script><style>.hiddenstyle{}</style>' +
              '<p><span title="hiddenattr" data-x="hiddendata">shown span</span></p>' +
              '<pre><code>const visiblecode = 1;</code></pre>',
            excerpt: 'Visible intro.',
          };
        },
      },
    });
    const blogId = await createBlog('alice', 'alice');
    await delivered(blogId, 'p', 'Title', 'source <!-- hiddensource -->');
    for (const hidden of [
      'hiddencomment',
      'draft note',
      'hiddenscript',
      'hiddenstyle',
      'hiddenattr',
      'hiddendata',
      'hiddensource',
      'title=',
      '<!--',
    ]) {
      expect(await slugsOf(hidden), hidden).toEqual([]);
    }
    expect(await slugsOf('shown span')).toEqual(['p']);
    expect(await slugsOf('visiblecode')).toEqual(['p']);
    const result = await h.services.search.search('visible');
    const snippet = result.ok ? (result.items[0]?.snippet ?? '') : '';
    expect(snippet).toBe('Visible intro. shown span const visiblecode = 1;');
  });

  it('lets an admin reindex revisions published before the migration', async () => {
    h.addUser('root', 'admin');
    const root = sessionPrincipal('root');
    const blogId = await createBlog('alice', 'alice');
    await delivered(blogId, 'old', 'Old post', 'legacy body text');
    // As left by migration 0020 for an earlier revision: no search text, body not searchable.
    h.database.sqlite.exec('UPDATE revisions SET search_text = NULL');
    h.database.sqlite.exec("UPDATE search_documents SET body = ''");
    expect(await slugsOf('legacy')).toEqual([]);
    expect(await slugsOf('old')).toEqual(['old']); // the title still is

    await expect(h.services.search.reindex(alice)).rejects.toThrow(); // not an admin
    expect(await h.services.search.pendingReindex(root)).toBe(1);
    expect(await h.services.search.reindex(root)).toEqual({ updated: 1, remaining: 0 });
    expect(await slugsOf('legacy')).toEqual(['old']);
    const audits = h.database.sqlite
      .prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'search.reindex'")
      .get() as { n: number };
    expect(audits.n).toBe(1);

    // Over the API: web session admins only.
    const res = await api.request('/api/admin/search/reindex', { method: 'POST', user: 'root' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: 0, remaining: 0 });
    expect(
      (await api.request('/api/admin/search/reindex', { method: 'POST', user: 'alice' })).status,
    ).toBe(403);
  });

  it('indexes posts delivered before the migration (backfill statements of 0020)', async () => {
    const blogId = await createBlog('alice', 'alice');
    await delivered(blogId, 'old', 'backfilled', 'x', ['legacy']);
    await draft(blogId, 'draft', 'backfilled draft', 'x', ['legacy']);
    const { sqlite } = h.database;
    sqlite.exec('DELETE FROM search_documents; DELETE FROM post_topics;');
    const migration = readFileSync(
      new URL('../../db/migrations/0020_topics_search.sql', import.meta.url),
      'utf8',
    );
    const backfill = migration
      .split('--> statement-breakpoint')
      .filter((s) => /^\s*(--[^\n]*\n\s*)*INSERT/.test(s));
    expect(backfill).toHaveLength(2);
    for (const statement of backfill) sqlite.exec(statement);
    expect(await slugsOf('backfilled')).toEqual(['old']);
    expect(await topicSlugs('legacy')).toEqual(['old']);
  });

  it('rejects empty, too long and too many words, and pages past the cap', async () => {
    expect(await h.services.search.search('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(await h.services.search.search('あ'.repeat(101))).toEqual({
      ok: false,
      reason: 'too_long',
    });
    expect(await h.services.search.search('a b c d e f')).toEqual({
      ok: false,
      reason: 'too_many_terms',
    });
    expect(await h.services.search.search('a', { page: 11 })).toEqual({
      ok: false,
      reason: 'page_out_of_range',
    });
  });

  it('pages results and returns a snippet around the match', async () => {
    const blogId = await createBlog('alice', 'alice');
    for (let i = 0; i < 21; i++) {
      await delivered(blogId, `p${i}`, `post ${i}`, `前置き。${'x'.repeat(100)} needle の説明`);
    }
    const first = await h.services.search.search('needle');
    expect(first.ok && first.items.length).toBe(20);
    expect(first.ok && first.hasMore).toBe(true);
    expect(first.ok && first.items[0]?.snippet).toMatch(/^…x+ needle の説明$/);
    const second = await h.services.search.search('needle', { page: 2 });
    expect(second.ok && second.items.length).toBe(1);
    expect(second.ok && second.hasMore).toBe(false);
  });
});

describe('topic pages', () => {
  it('lists delivered posts by normalized topic, instance-wide and per blog', async () => {
    const aliceBlog = await createBlog('alice', 'alice');
    const bobBlog = await createBlog('bob', 'bob');
    const bob = sessionPrincipal('bob');
    await delivered(aliceBlog, 'a1', 'A1', 'x', ['Cloudflare', ' react ', 'cloudflare', 3]);
    await delivered(bobBlog, 'b1', 'B1', 'x', ['cloudflare'], bob);
    const grace = await draft(aliceBlog, 'a2', 'A2', 'x', ['cloudflare']);
    await publish(grace.post.id, grace.revision.id);

    expect((await topicSlugs('cloudflare')).toSorted()).toEqual(['a1', 'b1']);
    expect(await topicSlugs('CloudFlare')).toHaveLength(2);
    expect(await topicSlugs('react')).toEqual(['a1']);
    expect(await topicSlugs('cloudflare', 'bob')).toEqual(['b1']);
    expect(await topicSlugs('cloudflare', 'alice')).toEqual(['a1']);
    expect(await topicSlugs('unknown')).toEqual([]);

    await deliver(grace.post.id);
    expect(await topicSlugs('cloudflare', 'alice')).toEqual(['a2', 'a1']);
    await expect(
      h.services.search.topicPosts('cloudflare', { handle: 'nobody' }),
    ).rejects.toThrow();
    await expect(h.services.search.topicPosts('   ')).rejects.toThrow();
  });

  it('follows topic changes of the published revision', async () => {
    const blogId = await createBlog('alice', 'alice');
    const postId = await delivered(blogId, 'p', 'P', 'x', ['old']);
    const head = (await h.services.posts.getPost(alice, postId)).revision;
    const next = await h.services.posts.updateDraft(alice, postId, {
      baseRevisionId: head.id,
      frontmatter: { topics: ['new'] },
    });
    expect(await topicSlugs('new')).toEqual([]);
    await publish(postId, next.revision.id);
    expect(await topicSlugs('new')).toEqual(['p']);
    expect(await topicSlugs('old')).toEqual([]);
  });

  it('exposes the normalized topics on the public post', async () => {
    const blogId = await createBlog('alice', 'alice');
    await delivered(blogId, 'p', 'P', 'x', ['Zenn', 'zenn', '', 'TypeScript']);
    const post = await h.services.public.getPost('alice', 'p');
    expect(post.topics).toEqual(['zenn', 'typescript']);
  });
});

describe('allowSearch', () => {
  it('keys the limiter by address (IPv6 per /64) and passes its verdict on', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    expect(await allowSearch({ SEARCH_LIMITER: { limit } }, '2001:db8:1:2:3::4')).toBe(false);
    expect(limit).toHaveBeenCalledWith({ key: 'search:2001:db8:1:2::/64' });
    expect(SEARCH_BURST_LIMIT).toEqual({ limit: 20, period: 60 });
  });

  it('allows every search without a binding and warns once on a public deployment', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const env = { BETTER_AUTH_URL: 'https://blog.example' };
      expect(await allowSearch(env, '192.0.2.1')).toBe(true);
      expect(await allowSearch(env, '192.0.2.1')).toBe(true);
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('SEARCH_LIMITER'))).toHaveLength(
        1,
      );
    } finally {
      warn.mockRestore();
    }
  });
});
