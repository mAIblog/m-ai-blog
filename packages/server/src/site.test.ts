import { legalTemplate, MAX_LEGAL_LENGTH, type PublicSite } from '@m-ai-blog/core';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createMarkdownRenderer } from './renderer.ts';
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

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

const themeZip = (
  manifest: Record<string, unknown>,
  css = '',
  extra: Record<string, Uint8Array> = {},
) =>
  zipSync({
    'theme.json': strToU8(JSON.stringify(manifest)),
    ...(css && { 'theme.css': strToU8(css) }),
    ...extra,
  });

const paper = {
  id: 'paper',
  name: 'Paper',
  version: '1.0.0',
  tokens: { color: { light: { accent: '#884422' } } },
  assets: [{ path: 'assets/bg.png', type: 'image' }],
};
const paperCss =
  '.site-header { background: url(assets/bg.png) } .bad { background: url(https://evil.example/x.png) }';

const importTheme = (zip: Uint8Array, user = 'admin', query = '') =>
  api.request(`/api/themes/import${query}`, {
    method: 'POST',
    user,
    headers: { 'Content-Type': 'application/zip' },
    body: zip,
  });

describe('site API', () => {
  it('serves public settings and restricts updates to admins', async () => {
    const res = await api.request('/api/site');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      name: 'm-ai-blog',
      tagline: null,
      logoUrl: null,
      activeThemeId: 'default',
      allowBlogAppearanceOverride: true,
    });

    const update = { name: 'Ikablog', tagline: '  hello ' };
    expect((await api.request('/api/site', { method: 'PUT', body: json(update) })).status).toBe(
      401,
    );
    expect(
      (await api.request('/api/site', { method: 'PUT', user: 'alice', body: json(update) })).status,
    ).toBe(403);
    const ok = await api.request('/api/site', { method: 'PUT', user: 'admin', body: json(update) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ name: 'Ikablog', tagline: 'hello' });
  });

  it('uploads site images, serves them under /media/site and replaces old files', async () => {
    const form = new FormData();
    form.set('file', new File([PNG], 'logo.png', { type: 'image/png' }));
    const res = await api.request('/api/site/images/logo', {
      method: 'PUT',
      user: 'admin',
      body: form,
    });
    expect(res.status).toBe(200);
    const { logoUrl } = (await res.json()) as { logoUrl: string };
    expect(logoUrl).toMatch(/^\/media\/site\/logo\/.+\.png$/);

    const media = await api.request(logoUrl);
    expect(media.status).toBe(200);
    expect(media.headers.get('Content-Type')).toBe('image/png');
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(PNG);

    const second = await api.request('/api/site/images/logo', {
      method: 'PUT',
      user: 'admin',
      headers: { 'Content-Type': 'image/png' },
      body: PNG,
    });
    const next = ((await second.json()) as { logoUrl: string }).logoUrl;
    expect(next).not.toBe(logoUrl);
    expect((await api.request(logoUrl)).status).toBe(404);

    const cleared = await api.request('/api/site/images/logo', { method: 'DELETE', user: 'admin' });
    expect(((await cleared.json()) as { logoUrl: null }).logoUrl).toBeNull();
    expect(h.blobs.objects.size).toBe(0);
  });

  it('keeps an optional dark-mode logo next to the logo', async () => {
    const put = (kind: string) =>
      api.request(`/api/site/images/${kind}`, {
        method: 'PUT',
        user: 'admin',
        headers: { 'Content-Type': 'image/png' },
        body: PNG,
      });
    const site = async () => (await (await api.request('/api/site')).json()) as PublicSite;

    expect(await site()).toMatchObject({ logoUrl: null, logoDarkUrl: null });
    expect((await put('logo_dark')).status).toBe(200);
    expect((await put('logo')).status).toBe(200);
    const both = await site();
    expect(both.logoUrl).toMatch(/^\/media\/site\/logo\/.+\.png$/);
    expect(both.logoDarkUrl).toMatch(/^\/media\/site\/logo_dark\/.+\.png$/);
    expect((await api.request(both.logoDarkUrl!)).status).toBe(200);

    // Clearing one leaves the other in place.
    await api.request('/api/site/images/logo', { method: 'DELETE', user: 'admin' });
    expect(await site()).toMatchObject({ logoUrl: null, logoDarkUrl: both.logoDarkUrl });
    const cleared = await api.request('/api/site/images/logo_dark', {
      method: 'DELETE',
      user: 'admin',
    });
    expect(((await cleared.json()) as PublicSite).logoDarkUrl).toBeNull();
    expect((await api.request(both.logoDarkUrl!)).status).toBe(404);
    expect(h.blobs.objects.size).toBe(0);

    expect(
      (
        await api.request('/api/site/images/logo_dark', {
          method: 'PUT',
          user: 'alice',
          headers: { 'Content-Type': 'image/png' },
          body: PNG,
        })
      ).status,
    ).toBe(403);
    const svg = await api.request('/api/site/images/logo_dark', {
      method: 'PUT',
      user: 'admin',
      headers: { 'Content-Type': 'image/svg+xml' },
      body: '<svg onload="alert(1)"/>',
    });
    expect(svg.status).toBe(415);
  });

  it('rejects SVG and unknown kinds', async () => {
    const svg = await api.request('/api/site/images/logo', {
      method: 'PUT',
      user: 'admin',
      headers: { 'Content-Type': 'image/svg+xml' },
      body: '<svg onload="alert(1)"/>',
    });
    expect(svg.status).toBe(415);
    const unknown = await api.request('/api/site/images/banner', {
      method: 'PUT',
      user: 'admin',
      headers: { 'Content-Type': 'image/png' },
      body: PNG,
    });
    expect(unknown.status).toBe(400);
  });
});

describe('themes API', () => {
  it('lists built-in themes for admins only', async () => {
    expect((await api.request('/api/themes', { user: 'alice' })).status).toBe(403);
    const res = await api.request('/api/themes', { user: 'admin' });
    const { themes } = (await res.json()) as { themes: Array<{ id: string; active: boolean }> };
    expect(themes.map((t) => [t.id, t.active])).toEqual([
      ['default', true],
      ['night', false],
    ]);
  });

  it('imports a zip, previews, activates and serves the compiled css', async () => {
    const zip = themeZip(paper, paperCss, { 'assets/bg.png': PNG });
    expect((await importTheme(zip, 'alice')).status).toBe(403);
    const res = await importTheme(zip);
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      theme: { id: string; active: boolean };
      warnings: string[];
    };
    expect(body.theme).toMatchObject({ id: 'paper', active: false });
    expect(body.warnings.some((w) => w.includes('evil.example'))).toBe(true);

    const preview = await api.request('/api/themes/paper/preview', { user: 'admin' });
    const { css } = (await preview.json()) as { css: string };
    expect(css).toContain('--mb-color-accent:#884422;');
    expect(css).toMatch(/url\("\/media\/site\/themes\/paper\/[0-9a-f]+\/assets\/bg\.png"\)/);
    expect(css).not.toContain('evil');

    // Still the default until activated.
    expect((await h.services.themes.active()).id).toBe('default');
    const act = await api.request('/api/themes/paper/activate', { method: 'POST', user: 'admin' });
    expect(act.status).toBe(200);
    const active = await h.services.themes.active();
    expect(active.id).toBe('paper');
    expect(active.css).toContain('@layer theme {');

    const assetUrl = /url\("([^"]+bg\.png)"\)/.exec(active.css)![1]!;
    const media = await api.request(assetUrl);
    expect(media.status).toBe(200);
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(PNG);

    expect(
      ((await (await api.request('/api/site')).json()) as { activeThemeId: string }).activeThemeId,
    ).toBe('paper');
  });

  it('exports a theme that imports again unchanged', async () => {
    await importTheme(themeZip(paper, paperCss, { 'assets/bg.png': PNG }));
    const res = await api.request('/api/themes/paper/export', { user: 'admin' });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/zip');
    expect(res.headers.get('Content-Disposition')).toContain('paper-1.0.0.zip');
    const exported = new Uint8Array(await res.arrayBuffer());
    const again = await importTheme(exported, 'admin', '?replace=1');
    expect(again.status).toBe(200);
    expect(((await again.json()) as { replaced: boolean }).replaced).toBe(true);
    // Old assets are removed on replace; only the new copy remains.
    expect([...h.blobs.objects.keys()].filter((k) => k.endsWith('bg.png'))).toHaveLength(1);

    const builtin = await api.request('/api/themes/default/export', { user: 'admin' });
    expect(builtin.status).toBe(200);
  });

  it('rejects duplicates, reserved ids and invalid archives', async () => {
    const zip = themeZip(paper, '', { 'assets/bg.png': PNG });
    expect((await importTheme(zip)).status).toBe(201);
    const dup = await importTheme(zip);
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as { details: { reason: string } }).details.reason).toBe(
      'theme_exists',
    );

    expect((await importTheme(themeZip({ id: 'default', name: 'x' }))).status).toBe(409);
    expect((await importTheme(new Uint8Array([1, 2, 3]))).status).toBe(400);
    const missing = await importTheme(themeZip(paper));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { details: { reason: string } }).details.reason).toBe(
      'missing_asset',
    );
  });

  it('deletes inactive imported themes only', async () => {
    await importTheme(themeZip(paper, '', { 'assets/bg.png': PNG }));
    await api.request('/api/themes/paper/activate', { method: 'POST', user: 'admin' });
    expect(
      (await api.request('/api/themes/paper', { method: 'DELETE', user: 'admin' })).status,
    ).toBe(409);
    expect(
      (await api.request('/api/themes/default', { method: 'DELETE', user: 'admin' })).status,
    ).toBe(409);
    await api.request('/api/themes/night/activate', { method: 'POST', user: 'admin' });
    expect(
      (await api.request('/api/themes/paper', { method: 'DELETE', user: 'admin' })).status,
    ).toBe(204);
    expect(h.blobs.objects.size).toBe(0);
    expect(
      (await api.request('/api/themes/paper/activate', { method: 'POST', user: 'admin' })).status,
    ).toBe(404);
  });
});

describe('blog appearance API', () => {
  async function setupBlog() {
    const res = await api.request('/api/blogs', {
      method: 'POST',
      user: 'alice',
      body: json({ handle: 'alice', displayName: 'Alice', title: 'Blog' }),
    });
    return ((await res.json()) as { blog: { id: string } }).blog.id;
  }

  it('lets blog managers override accent, header image, icon and title', async () => {
    const blogId = await setupBlog();
    const form = new FormData();
    form.set('blogId', blogId);
    form.set('file', new File([PNG], 'h.png', { type: 'image/png' }));
    const upload = await api.request('/api/assets', { method: 'POST', user: 'alice', body: form });
    const { asset } = (await upload.json()) as { asset: { id: string; url: string } };

    const res = await api.request(`/api/blogs/${blogId}/appearance`, {
      method: 'PUT',
      user: 'alice',
      body: json({ title: 'New title', accentColor: '#336699', headerImageAssetId: asset.id }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      title: 'New title',
      accentColor: '#336699',
      overrideAllowed: true,
      effective: {
        accentColor: '#336699',
        headerImageUrl: asset.url,
        iconUrl: null,
        iconDarkUrl: null,
      },
    });

    expect(
      (
        await api.request(`/api/blogs/${blogId}/appearance`, {
          method: 'PUT',
          user: 'admin',
          body: json({ title: 'x' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api.request(`/api/blogs/${blogId}/appearance`, {
          method: 'PUT',
          user: 'alice',
          body: json({ accentColor: 'red;} body{x' }),
        })
      ).status,
    ).toBe(400);
  });

  const uploadAsset = async (blogId: string, user = 'alice') => {
    const form = new FormData();
    form.set('blogId', blogId);
    form.set('file', new File([PNG], 'i.png', { type: 'image/png' }));
    const res = await api.request('/api/assets', { method: 'POST', user, body: form });
    return ((await res.json()) as { asset: { id: string; url: string } }).asset;
  };

  it('keeps an optional dark-mode icon that only replaces an icon that is set', async () => {
    const blogId = await setupBlog();
    const [icon, dark] = [await uploadAsset(blogId), await uploadAsset(blogId)];
    const put = (body: unknown) =>
      api.request(`/api/blogs/${blogId}/appearance`, {
        method: 'PUT',
        user: 'alice',
        body: json(body),
      });

    // Without an icon the dark variant is stored but not shown.
    const darkOnly = await put({ iconDarkAssetId: dark.id });
    expect(darkOnly.status).toBe(200);
    expect(await darkOnly.json()).toMatchObject({
      iconAssetId: null,
      iconDarkAssetId: dark.id,
      effective: { iconUrl: null, iconDarkUrl: null },
    });

    await put({ iconAssetId: icon.id });
    expect(await h.services.site.getBlogAppearance(blogId)).toMatchObject({
      iconUrl: icon.url,
      iconDarkUrl: dark.url,
    });

    // Removing the dark icon leaves the icon; removing the icon hides the dark one too.
    await put({ iconDarkAssetId: null });
    expect(await h.services.site.getBlogAppearance(blogId)).toMatchObject({
      iconUrl: icon.url,
      iconDarkUrl: null,
    });
    await put({ iconDarkAssetId: dark.id });
    await put({ iconAssetId: null });
    expect(await h.services.site.getBlogAppearance(blogId)).toMatchObject({
      iconUrl: null,
      iconDarkUrl: null,
    });

    // Another blog's image is refused.
    const otherBlog = await api.request('/api/blogs', {
      method: 'POST',
      user: 'admin',
      body: json({ handle: 'otherblog', displayName: 'Other', title: 'Other blog' }),
    });
    const otherBlogId = ((await otherBlog.json()) as { blog: { id: string } }).blog.id;
    const foreign = await uploadAsset(otherBlogId, 'admin');
    expect((await put({ iconDarkAssetId: foreign.id })).status).toBe(400);
  });

  it('records changes in the audit log and accepts them from web sessions only', async () => {
    const blogId = await setupBlog();
    const icon = await uploadAsset(blogId);
    const put = await api.request(`/api/blogs/${blogId}/appearance`, {
      method: 'PUT',
      user: 'alice',
      body: json({ iconAssetId: icon.id }),
    });
    expect(put.status).toBe(200);
    const audits = h.database.sqlite
      .prepare(
        "SELECT metadata AS m FROM audit_log WHERE action = 'blog.appearance' AND blog_id = ?",
      )
      .all(blogId) as { m: string }[];
    expect(audits.map((a) => JSON.parse(a.m))).toEqual([{ iconAssetId: icon.id }]);
    await expect(
      h.services.site.updateBlogAppearance(h.agent('alice'), blogId, { iconAssetId: null }),
    ).rejects.toMatchObject({ code: 'forbidden', details: { reason: 'session_required' } });
    expect((await h.services.site.getBlogAppearance(blogId)).iconUrl).toBe(icon.url);
  });

  it('ignores and blocks overrides when the admin disallows them', async () => {
    const blogId = await setupBlog();
    await api.request(`/api/blogs/${blogId}/appearance`, {
      method: 'PUT',
      user: 'alice',
      body: json({ accentColor: '#336699' }),
    });
    await api.request('/api/site', {
      method: 'PUT',
      user: 'admin',
      body: json({ allowBlogAppearanceOverride: false }),
    });
    expect((await h.services.site.getBlogAppearance(blogId)).accentColor).toBeNull();
    const blocked = await api.request(`/api/blogs/${blogId}/appearance`, {
      method: 'PUT',
      user: 'alice',
      body: json({ accentColor: '#000000' }),
    });
    expect(blocked.status).toBe(403);
    // The title is not an override and stays editable.
    const title = await api.request(`/api/blogs/${blogId}/appearance`, {
      method: 'PUT',
      user: 'alice',
      body: json({ title: 'Renamed' }),
    });
    expect(title.status).toBe(200);
  });
});

describe('markdown renderer', () => {
  it('renders Zenn markdown with Shiki highlighting and an excerpt', async () => {
    const renderer = createMarkdownRenderer();
    const { html, excerpt } = await renderer.render(
      '# Title\n\nHello **world**\n\n```ts\nconst a = 1;\n```\n\n<script>alert(1)</script>\n',
    );
    expect(html).toContain('<strong>world</strong>');
    expect(html).toContain('--shiki-light');
    expect(html).not.toContain('<script>');
    expect(excerpt).toContain('Hello world');
  });
});

describe('legal pages', () => {
  const putLegal = (body: unknown, user?: string) =>
    api.request('/api/site/legal', { method: 'PUT', ...(user && { user }), body: json(body) });

  it('lets only instance admins read and edit the documents', async () => {
    expect((await api.request('/api/site/legal')).status).toBe(401);
    expect((await api.request('/api/site/legal', { user: 'alice' })).status).toBe(403);
    expect((await putLegal({ terms: '# 規約' })).status).toBe(401);
    expect((await putLegal({ terms: '# 規約' }, 'alice')).status).toBe(403);
    expect(await h.services.site.getLegalDocument('terms')).toBeNull();

    const before = await api.request('/api/site', {});
    expect(await before.json()).toMatchObject({ legal: { terms: false, privacy: false } });
    const empty = await api.request('/api/site/legal', { user: 'admin' });
    expect(await empty.json()).toEqual({
      terms: { markdown: null, updatedAt: null },
      privacy: { markdown: null, updatedAt: null },
    });
  });

  it('publishes, updates and removes the documents', async () => {
    const res = await putLegal({ terms: '# 規約\r\n\n本文\n\n', privacy: '   ' }, 'admin');
    expect(res.status).toBe(200);
    const saved = (await res.json()) as {
      terms: { markdown: string; updatedAt: string };
      privacy: { markdown: null };
    };
    expect(saved.terms.markdown).toBe('# 規約\n\n本文');
    expect(saved.terms.updatedAt).toBeTruthy();
    expect(saved.privacy.markdown).toBeNull();
    expect((await (await api.request('/api/site')).json()) as unknown).toMatchObject({
      legal: { terms: true, privacy: false },
    });

    const doc = await h.services.site.getLegalDocument('terms');
    expect(doc).toMatchObject({ kind: 'terms', title: '利用規約', markdown: '# 規約\n\n本文' });
    expect(doc?.html).toContain('本文');
    expect(await h.services.site.getLegalDocument('privacy')).toBeNull();

    // Leaving a field out keeps it, and an unchanged text keeps its date.
    h.clock.advanceMinutes(1);
    const again = (await (await putLegal({ terms: '# 規約\n\n本文' }, 'admin')).json()) as {
      terms: { updatedAt: string };
    };
    expect(again.terms.updatedAt).toBe(saved.terms.updatedAt);

    const removed = (await (await putLegal({ terms: null }, 'admin')).json()) as {
      terms: { markdown: null; updatedAt: null };
    };
    expect(removed.terms).toEqual({ markdown: null, updatedAt: null });
    expect(await h.services.site.getLegalDocument('terms')).toBeNull();

    const audits = h.database.sqlite
      .prepare("SELECT metadata AS m FROM audit_log WHERE action = 'site.update_legal'")
      .all() as { m: string }[];
    expect(audits.map((a) => JSON.parse(a.m))).toEqual([
      { terms: 'updated' },
      { terms: 'removed' },
    ]);
  });

  it('rejects documents that are too long and edits from agents', async () => {
    const long = 'a'.repeat(MAX_LEGAL_LENGTH + 1);
    expect((await putLegal({ privacy: long }, 'admin')).status).toBe(400);
    await expect(
      h.services.site.updateLegal(h.agent('admin'), { terms: '# 規約' }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('renders the documents through the sanitizing Markdown renderer', async () => {
    const { html } = await createMarkdownRenderer({ highlight: false }).render(
      '# 規約\n\n<script>alert(1)</script>\n\n[link](javascript:alert(1))\n',
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toMatch(/href="javascript:/i);
  });

  it('ships Japanese templates that cover what the instance stores', () => {
    const privacy = legalTemplate('privacy', 'Ikablog');
    expect(privacy).toContain('Ikablog');
    for (const topic of [
      'メールアドレス',
      '表示名',
      'リビジョン',
      '画像',
      'AI エージェント',
      '監査ログ',
      'ActivityPub',
      'Cookie',
      'アクセス解析',
      '削除の方法',
    ]) {
      expect(privacy).toContain(topic);
    }
    // Accounts are deleted by the user (design §7.4.1), not on request to the operator.
    expect(privacy).toContain('アカウントを削除');
    expect(privacy).toContain('エクスポート');
    expect(privacy).not.toContain('運営者に連絡してください');
    const terms = legalTemplate('terms', '  ');
    expect(terms).toContain('# 利用規約');
    expect(terms).toContain('このサイト');
  });
});
