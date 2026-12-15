import { sessionPrincipal } from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { isServerPath } from './app.ts';
import { createHarness, createTestApp, type Harness } from './testing.ts';

let h: Harness;
let api: ReturnType<typeof createTestApp>;

beforeEach(() => {
  h = createHarness();
  h.addUser('alice');
  h.addUser('admin', 'admin');
  api = createTestApp(h);
});

afterEach(() => h.database.close());

const json = (body: unknown) => JSON.stringify(body);

async function setupPost() {
  const blogRes = await api.request('/api/blogs', {
    method: 'POST',
    user: 'alice',
    body: json({ handle: 'alice', displayName: 'Alice', title: 'Blog' }),
  });
  expect(blogRes.status).toBe(201);
  const { blog } = (await blogRes.json()) as { blog: { id: string } };
  const postRes = await api.request('/api/posts', {
    method: 'POST',
    user: 'alice',
    body: json({ blogId: blog.id, slug: 'first', title: 'First', bodyMd: 'a\nb\n' }),
  });
  expect(postRes.status).toBe(201);
  const { post, revision } = (await postRes.json()) as {
    post: { id: string };
    revision: { id: string };
  };
  return { blogId: blog.id, postId: post.id, revisionId: revision.id };
}

async function publishViaApi(postId: string, revisionId: string) {
  expect(
    (
      await api.request(`/api/posts/${postId}/review`, {
        method: 'POST',
        user: 'alice',
        body: json({ revisionId }),
      })
    ).status,
  ).toBe(200);
  const res = await api.request(`/api/posts/${postId}/approve`, {
    method: 'POST',
    user: 'alice',
    body: json({ revisionId }),
  });
  expect(res.status).toBe(200);
  h.clock.advanceMinutes(10);
  await h.services.posts.executeFederate({ postId });
}

describe('REST API', () => {
  it('requires authentication for write endpoints', async () => {
    expect((await api.request('/api/blogs')).status).toBe(401);
    expect((await api.request('/api/posts', { method: 'POST', body: json({}) })).status).toBe(401);
  });

  it('validates input with 400', async () => {
    const res = await api.request('/api/posts', {
      method: 'POST',
      user: 'alice',
      body: json({ blogId: 'x' }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('validation');
  });

  it('enforces optimistic locking via baseRevisionId or If-Match', async () => {
    const { postId, revisionId } = await setupPost();
    const ok = await api.request(`/api/posts/${postId}`, {
      method: 'PATCH',
      user: 'alice',
      headers: { 'If-Match': `"${revisionId}"` },
      body: json({ bodyMd: 'v2' }),
    });
    expect(ok.status).toBe(201);
    expect(ok.headers.get('ETag')).not.toBe(`"${revisionId}"`);

    const stale = await api.request(`/api/posts/${postId}`, {
      method: 'PATCH',
      user: 'alice',
      body: json({ baseRevisionId: revisionId, bodyMd: 'v3' }),
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: 'conflict',
      details: { reason: 'stale_base' },
    });

    const missing = await api.request(`/api/posts/${postId}`, {
      method: 'PATCH',
      user: 'alice',
      body: json({ bodyMd: 'v4' }),
    });
    expect(missing.status).toBe(428);
  });

  it('rejects approval from agent tokens', async () => {
    const { postId, revisionId } = await setupPost();
    await api.request(`/api/posts/${postId}/review`, {
      method: 'POST',
      user: 'alice',
      agent: 'claude',
      body: json({ revisionId }),
    });
    const res = await api.request(`/api/posts/${postId}/approve`, {
      method: 'POST',
      user: 'alice',
      agent: 'claude',
      body: json({ revisionId }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ reason: 'session_required' });
  });

  it('delivers now and withholds delivery from a web session only', async () => {
    const { postId, revisionId } = await setupPost();
    await api.request(`/api/posts/${postId}/review`, {
      method: 'POST',
      user: 'alice',
      body: json({ revisionId }),
    });
    const early = await api.request(`/api/posts/${postId}/deliver-now`, {
      method: 'POST',
      user: 'alice',
    });
    expect(early.status).toBe(409);
    const approved = await api.request(`/api/posts/${postId}/approve`, {
      method: 'POST',
      user: 'alice',
      body: json({ revisionId }),
    });
    // Approval publishes on the site right away; delivery waits for the grace period.
    expect(await approved.json()).toMatchObject({
      dispatch: 'immediate',
      post: { status: 'published', federationState: 'pending' },
    });
    for (const path of ['deliver-now', 'withhold-delivery']) {
      const viaAgent = await api.request(`/api/posts/${postId}/${path}`, {
        method: 'POST',
        user: 'alice',
        agent: 'claude',
      });
      expect(viaAgent.status).toBe(403);
      expect(await viaAgent.json()).toMatchObject({ reason: 'session_required' });
      expect((await api.request(`/api/posts/${postId}/${path}`, { method: 'POST' })).status).toBe(
        401,
      );
    }

    const withheld = await api.request(`/api/posts/${postId}/withhold-delivery`, {
      method: 'POST',
      user: 'alice',
    });
    expect(withheld.status).toBe(200);
    expect(await withheld.json()).toMatchObject({ post: { federationState: 'withheld' } });

    const res = await api.request(`/api/posts/${postId}/deliver-now`, {
      method: 'POST',
      user: 'alice',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      post: { status: 'published', publishedRevisionId: revisionId, federationState: 'delivered' },
      revision: { id: revisionId },
    });
    const again = await api.request(`/api/posts/${postId}/deliver-now`, {
      method: 'POST',
      user: 'alice',
    });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ details: { reason: 'already_delivered' } });
  });

  it('bounds the instance grace period to 0..10080 minutes', async () => {
    const put = (publishGraceMinutes: unknown) =>
      api.request('/api/settings/instance', {
        method: 'PUT',
        user: 'admin',
        body: json({ publishGraceMinutes }),
      });
    expect((await put(0)).status).toBe(200);
    const max = await put(10080);
    expect(max.status).toBe(200);
    expect(await max.json()).toMatchObject({ publishGraceMinutes: 10080 });
    for (const bad of [-1, 10081, 2.5, '10']) expect((await put(bad)).status).toBe(400);
    const forbidden = await api.request('/api/settings/instance', {
      method: 'PUT',
      user: 'alice',
      body: json({ publishGraceMinutes: 5 }),
    });
    expect(forbidden.status).toBe(403);
  });

  it('exposes the publish schedule and lets it be cancelled', async () => {
    const { postId, revisionId } = await setupPost();
    await api.request(`/api/posts/${postId}/review`, {
      method: 'POST',
      user: 'alice',
      body: json({ revisionId }),
    });
    await api.request(`/api/posts/${postId}/approve`, {
      method: 'POST',
      user: 'alice',
      body: json({
        revisionId,
        publishAt: new Date(h.clock.now().getTime() + 60 * 60_000).toISOString(),
      }),
    });
    const schedule = await api.request(`/api/posts/${postId}/publish-schedule`, { user: 'alice' });
    expect(await schedule.json()).toMatchObject({ status: 'scheduled', revisionId });
    const cancel = await api.request(`/api/posts/${postId}/publish-schedule`, {
      method: 'DELETE',
      user: 'alice',
    });
    expect(((await cancel.json()) as { post: { status: string } }).post.status).toBe('draft');
  });

  it('serves public pages, history and diff according to the display level', async () => {
    const { postId, revisionId } = await setupPost();
    await publishViaApi(postId, revisionId);
    const patched = (await (
      await api.request(`/api/posts/${postId}`, {
        method: 'PATCH',
        user: 'alice',
        body: json({ baseRevisionId: revisionId, bodyMd: 'a\nc\n' }),
      })
    ).json()) as { revision: { id: string } };
    await publishViaApi(postId, patched.revision.id);

    const page = await api.request('/api/public/@alice/first');
    expect(page.status).toBe(200);
    expect(await page.json()).toMatchObject({
      title: 'First',
      html: '<article>a\nc\n</article>',
      revisionDisplay: { level: 'off', diffAvailable: false },
    });
    expect((await api.request(`/api/posts/${postId}/revisions`)).status).toBe(403);

    const setLevel = await api.request('/api/settings/revision-display', {
      method: 'PUT',
      user: 'admin',
      body: json({ default: 'diff' }),
    });
    expect(setLevel.status).toBe(200);
    const history = (await (await api.request(`/api/posts/${postId}/revisions`)).json()) as {
      versions: unknown[];
    };
    expect(history.versions).toHaveLength(2);
    const diff = await api.request(`/api/posts/${postId}/diff?from=1&to=2`);
    expect(diff.status).toBe(200);
    expect(await diff.json()).toMatchObject({ from: { version: 1 }, to: { version: 2 } });

    const profile = await api.request('/api/public/@alice');
    expect(((await profile.json()) as { posts: unknown[] }).posts).toHaveLength(1);
    expect((await api.request('/api/public/@nobody')).status).toBe(404);
  });

  it('returns 400 when a blog level exceeds the instance cap', async () => {
    const { blogId } = await setupPost();
    await api.request('/api/settings/revision-display', {
      method: 'PUT',
      user: 'admin',
      body: json({ cap: 'updated' }),
    });
    const res = await api.request(`/api/settings/revision-display/blogs/${blogId}`, {
      method: 'PUT',
      user: 'alice',
      body: json({ level: 'history' }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ details: { reason: 'exceeds_cap' } });
    const nonAdmin = await api.request('/api/settings/revision-display', {
      method: 'PUT',
      user: 'alice',
      body: json({ cap: 'diff' }),
    });
    expect(nonAdmin.status).toBe(403);
  });

  it('runs the two-step upload with a one-time token and serves media with cache headers', async () => {
    const { blogId } = await setupPost();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const ticketRes = await api.request('/api/assets/upload-url', {
      method: 'POST',
      user: 'alice',
      body: json({ blogId, filename: 'x.png', mime: 'image/png', size: bytes.byteLength }),
    });
    expect(ticketRes.status).toBe(201);
    const ticket = (await ticketRes.json()) as { assetId: string; uploadUrl: string };
    const path = new URL(ticket.uploadUrl).pathname;

    const put = () =>
      api.request(path, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: bytes });
    expect((await put()).status).toBe(200);
    expect((await put()).status).toBe(410);

    const fin = await api.request(`/api/assets/${ticket.assetId}/finalize`, {
      method: 'POST',
      user: 'alice',
    });
    const { asset } = (await fin.json()) as { asset: { url: string; id: string } };
    const media = await api.request(asset.url);
    expect(media.status).toBe(200);
    expect(media.headers.get('Content-Type')).toBe('image/png');
    expect(media.headers.get('Cache-Control')).toContain('immutable');
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(bytes);
    const cached = await api.request(asset.url, { headers: { 'If-None-Match': `"${asset.id}"` } });
    expect(cached.status).toBe(304);
    expect((await api.request('/media/blogs/nope.png')).status).toBe(404);
  });

  it('accepts multipart browser uploads', async () => {
    const { blogId } = await setupPost();
    const form = new FormData();
    form.set('blogId', blogId);
    form.set('file', new File([new Uint8Array([9, 9])], 'p.webp', { type: 'image/webp' }));
    const res = await api.request('/api/assets', { method: 'POST', user: 'alice', body: form });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ asset: { mime: 'image/webp', status: 'ready' } });
  });

  it('renames the slug of an unpublished post without creating a revision', async () => {
    const { blogId, postId, revisionId } = await setupPost();
    const renamed = await api.request(`/api/posts/${postId}`, {
      method: 'PATCH',
      user: 'alice',
      body: json({ baseRevisionId: revisionId, slug: 'renamed' }),
    });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({
      created: false,
      post: { slug: 'renamed' },
      revision: { id: revisionId },
    });

    await api.request('/api/posts', {
      method: 'POST',
      user: 'alice',
      body: json({ blogId, slug: 'other', title: 'Other', bodyMd: '' }),
    });
    const taken = await api.request(`/api/posts/${postId}`, {
      method: 'PATCH',
      user: 'alice',
      body: json({ baseRevisionId: revisionId, slug: 'other' }),
    });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ details: { reason: 'slug_taken' } });

    await publishViaApi(postId, revisionId);
    const locked = await api.request(`/api/posts/${postId}`, {
      method: 'PATCH',
      user: 'alice',
      body: json({ baseRevisionId: revisionId, slug: 'again' }),
    });
    expect(locked.status).toBe(409);
    expect(await locked.json()).toMatchObject({ details: { reason: 'slug_locked' } });
  });

  it('invites org members by email', async () => {
    h.addUser('bob');
    const orgRes = await api.request('/api/blogs', {
      method: 'POST',
      user: 'alice',
      body: json({ kind: 'org', handle: 'team', displayName: 'Team', title: 'Team blog' }),
    });
    const { blog } = (await orgRes.json()) as { blog: { id: string } };
    const added = await api.request(`/api/blogs/${blog.id}/members`, {
      method: 'POST',
      user: 'alice',
      body: json({ email: 'BOB@example.test', role: 'author' }),
    });
    expect(added.status).toBe(201);
    const { invitation } = (await added.json()) as { invitation: { id: string } };
    // Membership needs bob's consent.
    expect(
      ((await (await api.request('/api/blogs', { user: 'bob' })).json()) as { blogs: unknown[] })
        .blogs,
    ).toEqual([]);
    const mine = await api.request('/api/org-invitations', { user: 'bob' });
    expect(await mine.json()).toMatchObject({
      invitations: [{ invitation: { id: invitation.id }, org: { handle: 'team' } }],
    });
    const accept = await api.request(`/api/org-invitations/${invitation.id}/accept`, {
      method: 'POST',
      user: 'bob',
    });
    expect(accept.status).toBe(200);
    const bobBlogs = (await (await api.request('/api/blogs', { user: 'bob' })).json()) as {
      blogs: Array<{ role: string }>;
    };
    expect(bobBlogs.blogs).toMatchObject([{ role: 'author' }]);

    const unknown = await api.request(`/api/blogs/${blog.id}/members`, {
      method: 'POST',
      user: 'alice',
      body: json({ email: 'nobody@example.test', role: 'author' }),
    });
    expect(unknown.status).toBe(201);
    expect(await unknown.json()).toMatchObject({
      signupPath: expect.stringMatching(/^\/signup\?invite=[0-9a-f]{48}$/),
    });
    const empty = await api.request(`/api/blogs/${blog.id}/members`, {
      method: 'POST',
      user: 'alice',
      body: json({ role: 'author' }),
    });
    expect(empty.status).toBe(400);
  });

  it('serves RSS and Atom feeds', async () => {
    const { postId, revisionId } = await setupPost();
    await publishViaApi(postId, revisionId);
    const rss = await api.request('http://blog.test/feed.xml');
    expect(rss.headers.get('Content-Type')).toContain('application/rss+xml');
    expect(await rss.text()).toContain('http://blog.test/@alice/first');
    const atom = await api.request('http://blog.test/@alice/feed.xml?format=atom');
    expect(atom.headers.get('Content-Type')).toContain('application/atom+xml');
    expect((await api.request('http://blog.test/@nobody/feed.xml')).status).toBe(404);
  });
});

describe('sitemap.xml and robots.txt', () => {
  const urls = (xml: string) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

  it('lists delivered posts and blog tops only, with cache headers', async () => {
    const { blogId, postId, revisionId } = await setupPost();
    // Published on the site but still in its grace period: not listed yet.
    await api.request(`/api/posts/${postId}/review`, {
      method: 'POST',
      user: 'alice',
      body: json({ revisionId }),
    });
    await api.request(`/api/posts/${postId}/approve`, {
      method: 'POST',
      user: 'alice',
      body: json({ revisionId }),
    });
    let res = await api.request('http://blog.test/sitemap.xml');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/xml');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600');
    expect(urls(await res.text())).toEqual(['http://blog.test/']);

    h.clock.advanceMinutes(10);
    await h.services.posts.executeFederate({ postId });
    const alice = sessionPrincipal('alice');
    const draft = await h.services.posts.createDraft(alice, {
      blogId,
      slug: 'draft',
      title: 'Draft',
      bodyMd: 'x',
    });
    res = await api.request('http://blog.test/sitemap.xml');
    const xml = await res.text();
    expect(urls(xml)).toEqual([
      'http://blog.test/',
      'http://blog.test/@alice',
      'http://blog.test/@alice/first',
    ]);
    expect(xml).not.toContain(draft.post.slug);
    expect(xml).toMatch(/<lastmod>\d{4}-\d{2}-\d{2}T/);

    // Unpublished posts leave the sitemap.
    await h.services.posts.unpublish(alice, postId);
    expect(urls(await (await api.request('http://blog.test/sitemap.xml')).text())).toEqual([
      'http://blog.test/',
    ]);
  });

  it('leaves out posts whose delivery is withheld', async () => {
    const { postId, revisionId } = await setupPost();
    const alice = sessionPrincipal('alice');
    await h.services.posts.requestReview(alice, postId, { revisionId });
    await h.services.posts.approve(alice, postId, { revisionId });
    await h.services.posts.withholdDelivery(alice, postId);
    h.clock.advanceMinutes(10);
    const xml = await (await api.request('http://blog.test/sitemap.xml')).text();
    expect(xml).not.toContain('/@alice/first');
  });

  it('splits into a sitemap index beyond the per-file limit', async () => {
    const { blogId, postId, revisionId } = await setupPost();
    await publishViaApi(postId, revisionId);
    const alice = sessionPrincipal('alice');
    const second = await h.services.posts.createDraft(alice, {
      blogId,
      slug: 'second',
      title: 'Second',
      bodyMd: 'x',
    });
    await publishViaApi(second.post.id, second.revision.id);

    const sitemap = h.services.sitemap;
    const index = await sitemap.sitemap('https://x.test', undefined, 2);
    expect(index).toContain('<sitemapindex');
    expect(urls(index)).toEqual([
      'https://x.test/sitemap.xml?page=1',
      'https://x.test/sitemap.xml?page=2',
    ]);
    const pages = [
      urls(await sitemap.sitemap('https://x.test', 1, 2)),
      urls(await sitemap.sitemap('https://x.test', 2, 2)),
    ];
    expect(pages[0]).toEqual(['https://x.test/', 'https://x.test/@alice']);
    expect(pages[1]?.toSorted()).toEqual([
      'https://x.test/@alice/first',
      'https://x.test/@alice/second',
    ]);
    await expect(sitemap.sitemap('https://x.test', 3, 2)).rejects.toMatchObject({
      code: 'not_found',
    });
    expect((await api.request('http://blog.test/sitemap.xml?page=2')).status).toBe(404);
    expect((await api.request('http://blog.test/sitemap.xml?page=x')).status).toBe(400);
  });

  it('serves robots.txt', async () => {
    const res = await api.request('http://blog.test/robots.txt');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/plain');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=86400');
    const text = await res.text();
    expect(text).toContain('Disallow: /dashboard\n');
    expect(text).toContain('Disallow: /preview\n');
    expect(text).toContain('Sitemap: http://blog.test/sitemap.xml');
  });
});

describe('isServerPath (feeds and media)', () => {
  it('routes feeds and media to the server app', () => {
    expect(isServerPath('/sitemap.xml')).toBe(true);
    expect(isServerPath('/robots.txt')).toBe(true);
    expect(isServerPath('/feed.xml')).toBe(true);
    expect(isServerPath('/@alice/feed.xml')).toBe(true);
    expect(isServerPath('/media/blogs/x/y.png')).toBe(true);
    expect(isServerPath('/@alice')).toBe(false);
    expect(isServerPath('/@alice/first')).toBe(false);
  });
});
