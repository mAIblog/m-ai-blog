import { agentPrincipal, type AgentToolContext, type Principal } from '@m-ai-blog/core';
import type { PluginRuntime } from '@m-ai-blog/plugin-sdk';
import { sqlitePluginDatabase } from '@m-ai-blog/plugin-sdk/testing';
import { attachPlugins, createApp, type ServerEnv } from '@m-ai-blog/server';
import { createHarness, type Harness } from '@m-ai-blog/server/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { i18n } from './index.ts';
import { normalizeLocale } from './locales.ts';

let h: Harness;
let runtime: PluginRuntime;
let alice: Principal;
let blogId: string;
let request: (path: string, init?: RequestInit & { user?: string }) => Promise<Response>;

async function publish(postId: string, revisionId: string) {
  await h.services.posts.requestReview(alice, postId, { revisionId });
  await h.services.posts.approve(alice, postId, { revisionId });
  h.clock.advanceMinutes(10);
  await h.services.posts.executeFederate({ postId });
}

beforeEach(async () => {
  h = createHarness();
  alice = h.addUser('alice');
  h.addUser('bob');
  runtime = attachPlugins(h.services, {
    plugins: [i18n],
    db: sqlitePluginDatabase(h.database.sqlite),
  });
  await runtime.ready();
  blogId = (
    await h.services.blogs.createUserBlog(alice, {
      handle: 'alice',
      displayName: 'Alice',
      title: 'Blog',
    })
  ).blog.id;
  const app = createApp({
    plugins: [i18n],
    services: () => h.services,
    resolvePrincipal: async (c) => {
      const userId = c.req.header('x-test-user');
      return userId ? { via: 'session', userId } : null;
    },
  });
  request = (path, init = {}) => {
    const headers = new Headers(init.headers);
    if (init.user) headers.set('x-test-user', init.user);
    if (typeof init.body === 'string') headers.set('content-type', 'application/json');
    return Promise.resolve(app.request(path, { ...init, headers }, {} as ServerEnv));
  };
});

afterEach(() => {
  h.database.close();
});

const API = '/api/plugins/i18n';

async function source() {
  return h.services.posts.createDraft(alice, {
    blogId,
    slug: 'hello',
    title: 'こんにちは',
    bodyMd: '# 見出し\n\n本文\n',
    frontmatter: { topics: ['a'] },
  });
}

describe('locales', () => {
  it('normalizes BCP 47 tags', () => {
    expect(normalizeLocale('EN-us')).toBe('en-US');
    expect(normalizeLocale('zh-hant')).toBe('zh-Hant');
    expect(normalizeLocale('not a locale')).toBeNull();
    expect(normalizeLocale('x')).toBeNull();
  });
});

describe('i18n plugin', () => {
  it('creates a translation draft that copies the source and joins its group', async () => {
    const { post } = await source();
    const res = await request(`${API}/posts/${post.id}/translations`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ locale: 'en' }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      created: boolean;
      locale: string;
      post: { id: string; slug: string; status: string };
      revision: { title: string; bodyMd: string; frontmatterJson: unknown };
    };
    expect(body).toMatchObject({ created: true, locale: 'en', post: { slug: 'hello-en' } });
    expect(body.post.status).toBe('draft');
    expect(body.revision.bodyMd).toBe('# 見出し\n\n本文\n');
    expect(body.revision.frontmatterJson).toEqual({ topics: ['a'] });

    // Asking again returns the same draft.
    const again = await request(`${API}/posts/${post.id}/translations`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ locale: 'en' }),
    });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { post: { id: string } }).post.id).toBe(body.post.id);

    const overview = (await (
      await request(`${API}/posts/${body.post.id}`, { user: 'alice' })
    ).json()) as { locale: string; versions: Array<{ locale: string; source: boolean }> };
    expect(overview.locale).toBe('en');
    expect(overview.versions.map((v) => [v.locale, v.source])).toEqual([
      ['ja', true],
      ['en', false],
    ]);
  });

  it('rejects the source locale, disabled locales and other users', async () => {
    const { post } = await source();
    const create = (locale: string, user = 'alice') =>
      request(`${API}/posts/${post.id}/translations`, {
        method: 'POST',
        user,
        body: JSON.stringify({ locale }),
      });
    expect((await create('ja')).status).toBe(400);
    expect((await create('fr')).status).toBe(400);
    expect((await create('en', 'bob')).status).toBe(404);
    expect((await request(`${API}/posts/${post.id}`)).status).toBe(403);

    await runtime.update('i18n', { settings: { defaultLocale: 'ja', locales: [] } });
    expect((await create('fr')).status).toBe(201);
  });

  it('changes the language of a post but keeps one post per locale in a group', async () => {
    const { post } = await source();
    const setLocale = (id: string, locale: string) =>
      request(`${API}/posts/${id}/locale`, {
        method: 'PUT',
        user: 'alice',
        body: JSON.stringify({ locale }),
      });
    expect((await setLocale(post.id, 'en')).status).toBe(200);
    const created = await h.services.posts.createDraft(alice, {
      blogId,
      title: 't',
      bodyMd: 'b',
    });
    expect((await setLocale(created.post.id, 'ja')).status).toBe(200);
    const res = await request(`${API}/posts/${post.id}/translations`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ locale: 'ja' }),
    });
    const translation = (await res.json()) as { post: { id: string } };
    expect(res.status).toBe(201);
    expect((await setLocale(translation.post.id, 'en')).status).toBe(409);
  });

  it('counts translate_post against the daily quota of new drafts', async () => {
    const admin = h.addUser('admin', 'admin');
    h.clock.current = new Date();
    await h.services.settings.updateInstanceGeneral(admin, { agentDailyLimits: { drafts: 1 } });
    const { post } = await source();
    const tool = h.services.agentTools.get('translate_post');
    const ctx = {
      principal: agentPrincipal('alice', 'agent-1'),
      grant: { blogIds: [blogId] },
      services: h.services,
      origin: 'http://localhost:3000',
      assertBlog() {},
    } as unknown as AgentToolContext;
    const first = (await tool!.handler({ post_id: post.id, locale: 'en' }, ctx)) as {
      created: boolean;
    };
    expect(first.created).toBe(true);
    // Returning the existing translation creates nothing and counts nothing.
    expect(await tool!.handler({ post_id: post.id, locale: 'en' }, ctx)).toMatchObject({
      created: false,
    });
    const other = await h.services.posts.createDraft(alice, {
      blogId,
      slug: 'other',
      title: '別の記事',
      bodyMd: '本文\n',
    });
    await expect(
      tool!.handler({ post_id: other.post.id, locale: 'en' }, ctx),
    ).rejects.toMatchObject({
      code: 'rate_limited',
      rateLimit: { kind: 'drafts', scope: 'user', max: 1, used: 1 },
    });
    expect((await h.services.agentQuotas.usage(alice)).used.drafts).toBe(1);
  });

  it('exposes the group through the translations port and forgets deleted posts', async () => {
    const { post, revision } = await source();
    const port = h.services.context.translations;
    expect(port).not.toBeNull();
    expect(await port!.versionsOf(post.id)).toEqual([]);
    const tool = h.services.agentTools.get('translate_post');
    expect(tool).toBeDefined();
    const ctx = {
      principal: agentPrincipal('alice', 'agent-1'),
      grant: { blogIds: [blogId] },
      services: h.services,
      origin: 'http://localhost:3000',
      assertBlog(id: string) {
        if (id !== blogId) throw new Error('blog not granted');
      },
    } as unknown as AgentToolContext;
    const result = (await tool!.handler({ post_id: post.id, locale: 'en' }, ctx)) as {
      created: boolean;
      translation: { post_id: string; head_revision_id: string };
      source: { body_md: string; locale: string };
    };
    expect(result.created).toBe(true);
    expect(result.source).toMatchObject({ locale: 'ja', body_md: revision.bodyMd });

    // The agent writes the translation like any draft.
    await h.services.posts.updateDraft(ctx.principal, result.translation.post_id, {
      baseRevisionId: result.translation.head_revision_id,
      title: 'Hello',
      bodyMd: '# Heading\n\nBody\n',
    });
    expect(await port!.versionsOf(post.id)).toEqual([
      { postId: post.id, locale: 'ja', source: true },
      { postId: result.translation.post_id, locale: 'en', source: false },
    ]);

    await publish(post.id, revision.id);
    await h.services.posts.deletePost(alice, result.translation.post_id);
    expect(await port!.versionsOf(post.id)).toEqual([]);

    await runtime.update('i18n', { enabled: false });
    await expect(tool!.handler({ post_id: post.id, locale: 'en' }, ctx)).rejects.toThrow(
      /disabled/,
    );
    expect(await port!.versionsOf(post.id)).toEqual([]);
  });
  it('lists published language versions in the sitemap with hreflang alternates', async () => {
    const { post, revision } = await source();
    await publish(post.id, revision.id);
    const res = await request(`${API}/posts/${post.id}/translations`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ locale: 'en' }),
    });
    const translation = (await res.json()) as { post: { id: string }; revision: { id: string } };
    const sitemap = () => h.services.sitemap.sitemap('https://x.test');

    // A draft translation is neither listed nor an alternate.
    let xml = await sitemap();
    expect(xml).toContain('<loc>https://x.test/@alice/hello</loc>');
    expect(xml).not.toContain('hreflang');
    expect(xml).not.toContain('hello-en');

    await publish(translation.post.id, translation.revision.id);
    xml = await sitemap();
    expect(xml).toContain('<loc>https://x.test/@alice/hello?lang=en</loc>');
    expect(xml).not.toContain('/@alice/hello-en');
    const alternates = [
      '<xhtml:link rel="alternate" hreflang="ja" href="https://x.test/@alice/hello"/>',
      '<xhtml:link rel="alternate" hreflang="en" href="https://x.test/@alice/hello?lang=en"/>',
      '<xhtml:link rel="alternate" hreflang="x-default" href="https://x.test/@alice/hello"/>',
    ];
    for (const alt of alternates) expect(xml.split(alt)).toHaveLength(3);

    // With the plugin off, each post stands alone again.
    await runtime.update('i18n', { enabled: false });
    xml = await sitemap();
    expect(xml).not.toContain('hreflang');
    expect(xml).toContain('<loc>https://x.test/@alice/hello-en</loc>');
  });
});
