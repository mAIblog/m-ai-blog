import type { Principal } from '@m-ai-blog/core';
import { definePlugin, defineConfig, settingsFields } from '@m-ai-blog/plugin-sdk';
import { sqlitePluginDatabase } from '@m-ai-blog/plugin-sdk/testing';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { z } from 'zod';
import { createApp } from './app.ts';
import type { ServerEnv } from './env.ts';
import { attachPlugins } from './services.ts';
import { createHarness, type Harness } from './testing.ts';

let h: Harness;
let alice: Principal;
const calls: string[] = [];

const settingsSchema = z.object({
  greeting: z.string().max(40).default('hello'),
  blockDrafts: z.boolean().default(false).describe('Refuse to publish posts titled "draft"'),
  limit: z.number().int().min(1).max(10).default(3),
  mode: z.enum(['a', 'b']).default('a'),
  hosts: z.array(z.string()).default([]),
});

const demo = definePlugin({
  name: 'demo',
  version: '1.2.3',
  title: 'Demo',
  defaultEnabled: true,
  settingsSchema,
  migrations: [
    { id: '0001_init', statements: ['CREATE TABLE demo_events (name TEXT NOT NULL)'] },
    { id: '0002_more', statements: ['ALTER TABLE demo_events ADD COLUMN detail TEXT'] },
  ],
  hooks: {
    'post:afterPublish': async ({ post }, ctx) => {
      const { greeting } = await ctx.settings();
      calls.push(`published:${post.slug}:${greeting}`);
      await ctx.db.run('INSERT INTO demo_events (name, detail) VALUES (?, ?)', [
        'publish',
        post.id,
      ]);
      await ctx.jobs.enqueue('ping', { postId: post.id }, { delaySeconds: 30 });
    },
    'post:beforePublish': async ({ revision }, ctx) => {
      const { blockDrafts } = await ctx.settings();
      return blockDrafts && revision.title === 'draft'
        ? { allow: false, reason: 'demo_says_no' }
        : undefined;
    },
  },
  jobs: {
    ping: async (payload) => {
      calls.push(`job:${JSON.stringify(payload)}`);
    },
  },
  mcpTools: [
    {
      name: 'demo_echo',
      description: 'Echo',
      requiredScope: 'posts:read',
      inputSchema: z.object({ text: z.string() }),
      handler: async (input: { text: string }) => ({ echo: input.text }),
    },
  ],
  routes: {
    paths: ['/demo'],
    match: (request) =>
      new URL(request.url).pathname.startsWith('/@') &&
      (request.headers.get('accept') ?? '').includes('application/x-demo'),
    app: (ctx) =>
      new Hono<{ Bindings: { principal(): Promise<Principal | null> } }>()
        .get('/demo/hello', async (c) =>
          c.json({
            greeting: (await ctx.settings()).greeting,
            user: (await c.env.principal())?.userId ?? null,
          }),
        )
        .get('/:handle{@.+}', (c) =>
          c.req.param('handle') === '@known' ? c.json({ negotiated: true }) : c.notFound(),
        ),
  },
});

function setup(config: Parameters<typeof createHarness>[0] = {}) {
  h = createHarness(config);
  alice = h.addUser('alice');
  h.addUser('root', 'admin');
  const runtime = attachPlugins(h.services, {
    plugins: [demo],
    db: sqlitePluginDatabase(h.database.sqlite),
    origin: 'http://localhost:3000',
  });
  const app = createApp({
    plugins: [demo],
    services: () => h.services,
    resolvePrincipal: async (c) => {
      const userId = c.req.header('x-test-user');
      return userId ? { via: 'session', userId } : null;
    },
  });
  const request = (path: string, init: RequestInit & { user?: string } = {}) => {
    const headers = new Headers(init.headers);
    if (init.user) headers.set('x-test-user', init.user);
    if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
    return app.request(path, { ...init, headers }, {} as ServerEnv);
  };
  return { runtime, request };
}

async function publish(title: string, slug: string) {
  const blog =
    (await h.services.blogs.listMyBlogs(alice))[0]?.blog ??
    (
      await h.services.blogs.createUserBlog(alice, {
        handle: 'alice',
        displayName: 'Alice',
        title: 'Blog',
      })
    ).blog;
  const { post, revision } = await h.services.posts.createDraft(alice, {
    blogId: blog.id,
    slug,
    title,
    bodyMd: 'body\n',
  });
  await h.services.posts.requestReview(alice, post.id, { revisionId: revision.id });
  const approved = await h.services.posts.approve(alice, post.id, { revisionId: revision.id });
  h.clock.advanceMinutes(10);
  await h.services.posts.executeFederate({ postId: post.id });
  return approved.publish!;
}

beforeEach(() => {
  calls.length = 0;
});

afterEach(() => {
  (h as Harness | undefined)?.database.close();
  h = undefined as never;
});

describe('definePlugin / defineConfig', () => {
  it('validates names, migration ids and duplicates', () => {
    expect(() => definePlugin({ name: 'Bad Name', version: '1' })).toThrow(/invalid plugin name/);
    expect(() =>
      definePlugin({
        name: 'dup',
        version: '1',
        migrations: [
          { id: 'a', statements: [] },
          { id: 'a', statements: [] },
        ],
      }),
    ).toThrow(/duplicate migration/);
    expect(() => defineConfig({ plugins: [demo, demo] })).toThrow(/listed twice/);
  });

  it('derives form fields from the settings schema', () => {
    expect(settingsFields(settingsSchema).map((f) => [f.key, f.type])).toEqual([
      ['greeting', 'string'],
      ['blockDrafts', 'boolean'],
      ['limit', 'number'],
      ['mode', 'select'],
      ['hosts', 'string-list'],
    ]);
    const limit = settingsFields(settingsSchema).find((f) => f.key === 'limit');
    expect(limit).toMatchObject({ min: 1, max: 10 });
  });
});

describe('plugin runtime', () => {
  it('applies migrations once and connects hooks, settings and jobs', async () => {
    const { runtime } = setup();
    await runtime.ready();
    await runtime.ready();
    const applied = h.database.sqlite
      .prepare('SELECT plugin, id FROM plugin_migrations ORDER BY id')
      .all();
    expect(applied).toEqual([
      { plugin: 'demo', id: '0001_init' },
      { plugin: 'demo', id: '0002_more' },
    ]);

    const outcome = await publish('Hello', 'hello');
    expect(outcome.status).toBe('published');
    expect(calls).toEqual(['published:hello:hello']);
    expect(h.database.sqlite.prepare('SELECT name FROM demo_events').all()).toEqual([
      { name: 'publish' },
    ]);
    const job = h.jobs.sent.find((s) => s.message.type === 'plugin.job');
    expect(job).toMatchObject({
      delaySeconds: 30,
      message: { type: 'plugin.job', plugin: 'demo', job: 'ping' },
    });
    if (job?.message.type === 'plugin.job') await runtime.runJob(job.message);
    expect(calls.at(-1)).toMatch(/^job:\{"postId"/);
  });

  it('skips hooks, routes, jobs and tools of a disabled plugin', async () => {
    const { runtime, request } = setup();
    await runtime.update('demo', { enabled: false });
    expect((await publish('Hello', 'hello')).status).toBe('published');
    expect(calls).toEqual([]);
    expect((await request('/demo/hello')).status).toBe(404);
    await runtime.runJob({ plugin: 'demo', job: 'ping', payload: {} });
    expect(calls).toEqual([]);
    const tool = h.services.agentTools.get('demo_echo');
    await expect(tool?.handler({ text: 'x' }, {} as never)).rejects.toMatchObject({
      details: { reason: 'plugin_disabled' },
    });

    await runtime.update('demo', { enabled: true });
    expect((await request('/demo/hello')).status).toBe(200);
    expect(await tool?.handler({ text: 'x' }, {} as never)).toEqual({ echo: 'x' });
  });

  it('lets a post:beforePublish gate veto the publish', async () => {
    const { runtime } = setup();
    await runtime.update('demo', { settings: { blockDrafts: true } });
    const blocked = await publish('draft', 'blocked');
    expect(blocked).toEqual({ status: 'blocked', reason: 'demo_says_no' });
    expect(calls).toEqual([]);
    expect((await publish('Fine', 'fine')).status).toBe('published');
  });

  it('validates settings against the schema', async () => {
    const { runtime } = setup();
    await expect(runtime.update('demo', { settings: { limit: 99 } })).rejects.toMatchObject({
      code: 'validation',
    });
    const info = await runtime.update('demo', {
      settings: { greeting: 'hi', hosts: ['a.example'] },
    });
    expect(info.settings).toEqual({
      greeting: 'hi',
      blockDrafts: false,
      limit: 3,
      mode: 'a',
      hosts: ['a.example'],
    });
    expect(info.enabled).toBe(true);
    await expect(runtime.update('nope', { enabled: true })).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('mounts plugin routes, with a soft match falling through on 404', async () => {
    const { request } = setup();
    const hello = await request('/demo/hello', { user: 'alice' });
    expect(await hello.json()).toEqual({ greeting: 'hello', user: 'alice' });

    const negotiated = await request('/@known', { headers: { accept: 'application/x-demo' } });
    expect(await negotiated.json()).toEqual({ negotiated: true });
    const miss = await request('/@unknown', { headers: { accept: 'application/x-demo' } });
    expect(miss.status).toBe(404);
    expect(await miss.json()).toEqual({ error: 'not_found' });
  });
});

describe('plugin admin API', () => {
  it('is limited to instance admins', async () => {
    const { request } = setup();
    expect((await request('/api/instance/plugins')).status).toBe(401);
    expect((await request('/api/instance/plugins', { user: 'alice' })).status).toBe(403);

    const list = (await (await request('/api/instance/plugins', { user: 'root' })).json()) as {
      plugins: Array<{ name: string; enabled: boolean; panels: Array<{ fields: unknown[] }> }>;
    };
    expect(list.plugins).toHaveLength(1);
    expect(list.plugins[0]).toMatchObject({ name: 'demo', enabled: true });
    expect(list.plugins[0]?.panels[0]?.fields).toHaveLength(5);

    const updated = await request('/api/instance/plugins/demo', {
      method: 'PUT',
      user: 'root',
      body: JSON.stringify({ enabled: false, settings: { greeting: 'yo' } }),
    });
    expect(updated.status).toBe(200);
    expect(((await updated.json()) as { plugin: { enabled: boolean } }).plugin.enabled).toBe(false);

    const invalid = await request('/api/instance/plugins/demo', {
      method: 'PUT',
      user: 'root',
      body: JSON.stringify({ settings: { mode: 'zzz' } }),
    });
    expect(invalid.status).toBe(400);
  });
});
