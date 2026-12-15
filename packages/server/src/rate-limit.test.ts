import {
  DEFAULT_AGENT_DAILY_LIMITS,
  DomainError,
  RateLimitError,
  type AgentToolContext,
  type Principal,
} from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createBurstLimiter, MCP_BURST_LIMITS } from './mcp/rate-limit.ts';
import { agentTools } from './mcp/server.ts';
import { createHarness, createTestApp, type Harness } from './testing.ts';

// Daily agent quotas (design §5.1) at the service level; the MCP / HTTP layer is covered in
// agent-flow.test.ts.

let h: Harness;
let alice: Principal;
let admin: Principal;
let blogId: string;

beforeEach(async () => {
  h = createHarness();
  // audit_log.created_at is wall-clock time: keep the service clock on it too.
  h.clock.current = new Date();
  alice = h.addUser('alice');
  admin = h.addUser('admin', 'admin');
  blogId = (
    await h.services.blogs.createUserBlog(alice, { handle: 'alice', displayName: 'A', title: 'A' })
  ).blog.id;
});

afterEach(() => h.database.close());

const agent = (clientId = 'claude') => h.agent('alice', clientId);

async function rejection(promise: Promise<unknown>): Promise<RateLimitError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(RateLimitError);
  return error as RateLimitError;
}

/** What an MCP create_draft does: quota check, then the draft. */
async function agentDraft(principal: Principal, blog = blogId) {
  await h.services.agentQuotas.check(principal, 'drafts', blog);
  return h.services.posts.createDraft(principal, { blogId: blog, title: 'T', bodyMd: 'x' });
}

describe('daily agent quotas', () => {
  it('has the documented defaults and lets the admin change them', async () => {
    expect(await h.services.agentQuotas.instanceLimits()).toEqual(DEFAULT_AGENT_DAILY_LIMITS);
    expect(DEFAULT_AGENT_DAILY_LIMITS).toMatchObject({
      drafts: 20,
      reviews: 30,
      publishes: 5,
      uploads: 100,
    });
    const general = await h.services.settings.updateInstanceGeneral(admin, {
      agentDailyLimits: { drafts: 3, uploads: 0 },
    });
    expect(general.agentDailyLimits).toMatchObject({ drafts: 3, uploads: 0, reviews: 30 });
    await expect(
      h.services.settings.updateInstanceGeneral(alice, { agentDailyLimits: { drafts: 1 } }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      h.services.settings.updateInstanceGeneral(admin, { agentDailyLimits: { drafts: -1 } }),
    ).rejects.toMatchObject({ code: 'validation' });
  });

  it('counts every agent of the user together and refuses past the limit with retry_after', async () => {
    await h.services.settings.updateInstanceGeneral(admin, { agentDailyLimits: { drafts: 2 } });
    await agentDraft(agent('claude'));
    await agentDraft(agent('cursor'));
    const error = await rejection(agentDraft(agent('claude')));
    expect(error.code).toBe('rate_limited');
    expect(error.rateLimit).toMatchObject({
      limit: 'daily',
      kind: 'drafts',
      scope: 'user',
      max: 2,
      used: 2,
      window_seconds: 86_400,
    });
    // The oldest counted draft leaves the window in (just under) 24 hours.
    expect(error.retryAfter).toBeGreaterThan(86_000);
    // (+1: the rows' wall-clock time is a little after the clock set in beforeEach)
    expect(error.retryAfter).toBeLessThanOrEqual(86_401);
    expect(error.message).toMatch(/Daily limit reached: 2\/2 new drafts/);

    // Recorded in the audit log, once per connection and limit (no flooding).
    await rejection(agentDraft(agent('claude')));
    const rows = h.database.sqlite
      .prepare(
        `SELECT agent_client_id, metadata FROM audit_log WHERE action = 'agent.rate_limited'`,
      )
      .all() as Array<{ agent_client_id: string; metadata: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.agent_client_id).toBe('claude');
    expect(JSON.parse(rows[0]?.metadata ?? '{}')).toMatchObject({ kind: 'drafts', max: 2 });

    // After 24 hours the window is free again.
    h.clock.advanceMinutes(24 * 60 + 1);
    await agentDraft(agent('claude'));
  });

  it('never limits humans, and their operations do not use the agent quota', async () => {
    await h.services.settings.updateInstanceGeneral(admin, {
      agentDailyLimits: { drafts: 1, uploads: 0 },
    });
    for (let i = 0; i < 3; i++) await agentDraft(alice);
    await h.services.agentQuotas.check(alice, 'uploads', blogId);
    // The human drafts above did not count: the agent still has its one draft.
    await agentDraft(agent());
    await rejection(agentDraft(agent()));
    const usage = await h.services.agentQuotas.usage(alice);
    expect(usage.used.drafts).toBe(1);
    expect(usage.limits.drafts).toBe(1);
    expect(usage.byClient.claude?.drafts).toBe(1);
    expect(usage.nextReleaseAt.drafts).not.toBeNull();
  });

  it('treats 0 as disabled for agents (no retry)', async () => {
    await h.services.settings.updateInstanceGeneral(admin, { agentDailyLimits: { reviews: 0 } });
    const error = await rejection(h.services.agentQuotas.check(agent(), 'reviews', blogId));
    expect(error.rateLimit).toMatchObject({ kind: 'reviews', max: 0, retry_after: null });
    expect(error.message).toMatch(/disabled/);
  });

  it('lets a blog owner be stricter than the instance, never looser', async () => {
    await h.services.agentPolicies.update(alice, blogId, { dailyDraftLimit: 1 });
    await expect(
      h.services.agentPolicies.update(alice, blogId, { dailyDraftLimit: 21 }),
    ).rejects.toMatchObject({ code: 'validation', details: { reason: 'exceeds_instance_limit' } });
    await agentDraft(agent());
    const error = await rejection(agentDraft(agent()));
    expect(error.rateLimit).toMatchObject({ scope: 'blog', blog_id: blogId, max: 1, used: 1 });

    // Another blog of the same user still has the instance limit.
    const other = (
      await h.services.blogs.createOrgBlog(alice, { handle: 'team', displayName: 'T', title: 'T' })
    ).blog.id;
    await agentDraft(agent(), other);

    // Lowering the instance value below the blog's caps the blog too.
    await h.services.agentPolicies.update(alice, blogId, {
      dailyDraftLimit: null,
      dailyUploadLimit: 5,
    });
    await h.services.settings.updateInstanceGeneral(admin, { agentDailyLimits: { uploads: 2 } });
    const view = await h.services.agentPolicies.get(alice, blogId);
    expect(view.dailyUploadLimit).toBe(5);
    expect(view.effectiveDailyLimits.uploads).toBe(2);
    expect(view.effectiveDailyLimits.drafts).toBe(20);
    expect(view.usageLast24h.drafts).toBe(1);

    // The blog's agent publish limit (dailyLimit) is capped by the instance as well.
    await h.services.agentPolicies.update(alice, blogId, { dailyLimit: 50 });
    await h.services.settings.updateInstanceGeneral(admin, { agentDailyLimits: { publishes: 2 } });
    expect((await h.services.agentPolicies.get(alice, blogId)).effectiveDailyLimits.publishes).toBe(
      2,
    );
  });

  it('refuses a request larger than the whole limit without retry_after', async () => {
    await h.services.settings.updateInstanceGeneral(admin, { agentDailyLimits: { imports: 5 } });
    await h.services.agentQuotas.check(agent(), 'imports', blogId, 5);
    const error = await rejection(h.services.agentQuotas.check(agent(), 'imports', blogId, 6));
    expect(error.rateLimit).toMatchObject({ kind: 'imports', max: 5, retry_after: null });
  });

  it('cannot be exceeded by concurrent operations (atomic reservation)', async () => {
    await h.services.settings.updateInstanceGeneral(admin, {
      agentDailyLimits: { drafts: 2, uploads: 3 },
    });
    const drafts = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) =>
        h.services.posts.createDraft(agent(i % 2 ? 'claude' : 'cursor'), {
          blogId,
          title: `T${i}`,
          bodyMd: 'x',
        }),
      ),
    );
    expect(drafts.filter((d) => d.status === 'fulfilled')).toHaveLength(2);
    for (const d of drafts.filter((d) => d.status === 'rejected')) {
      expect((d as PromiseRejectedResult).reason).toBeInstanceOf(RateLimitError);
    }
    const uploads = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) =>
        h.services.assets.requestUpload(agent(), {
          blogId,
          filename: `${i}.png`,
          mime: 'image/png',
          size: 10,
        }),
      ),
    );
    expect(uploads.filter((u) => u.status === 'fulfilled')).toHaveLength(3);
    const usage = await h.services.agentQuotas.usage(alice);
    expect(usage.used).toMatchObject({ drafts: 2, uploads: 3 });
  });

  it('gives the slot back when the operation fails, keeping the row as an audit trail', async () => {
    await h.services.settings.updateInstanceGeneral(admin, { agentDailyLimits: { drafts: 2 } });
    await h.services.posts.createDraft(agent(), { blogId, slug: 'same', title: 'T', bodyMd: 'x' });
    const failed = await h.services.posts
      .createDraft(agent(), { blogId, slug: 'same', title: 'T', bodyMd: 'x' })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(failed).not.toBeNull();
    expect(failed).not.toBeInstanceOf(RateLimitError);
    expect((await h.services.agentQuotas.usage(alice)).used.drafts).toBe(1);
    const actions = h.database.sqlite
      .prepare(
        `SELECT action FROM audit_log WHERE action LIKE 'post.create_draft%' ORDER BY action`,
      )
      .all() as Array<{ action: string }>;
    expect(actions.map((r) => r.action)).toEqual([
      'post.create_draft',
      'post.create_draft.aborted',
    ]);
    // The released slot is usable again.
    await h.services.posts.createDraft(agent(), { blogId, title: 'T', bodyMd: 'x' });
    await rejection(h.services.posts.createDraft(agent(), { blogId, title: 'T', bodyMd: 'x' }));
  });

  it('is enforced by the services, so a tool without its own check is counted too', async () => {
    await h.services.settings.updateInstanceGeneral(admin, {
      agentDailyLimits: { drafts: 1, reviews: 1 },
    });
    const principal = agent();
    // No checkQuota in the context: the services alone must refuse.
    const ctx = {
      principal,
      grant: { blogIds: [blogId], scopes: [] },
      services: h.services,
      origin: 'http://localhost:3000',
      assertBlog() {},
    } as unknown as AgentToolContext;
    const tool = (name: string) => {
      const found = agentTools(h.services).find((t) => t.name === name);
      if (!found) throw new Error(`no tool ${name}`);
      return found;
    };
    const created = (await tool('create_draft').handler(
      { blog_id: blogId, title: 'T', body_md: 'x' },
      ctx,
    )) as { post: { id: string }; revision: { id: string } };
    await rejection(
      tool('create_draft').handler({ blog_id: blogId, title: 'T', body_md: 'x' }, ctx),
    );
    await tool('request_review').handler({ revision_id: created.revision.id }, ctx);
    const second = await h.services.posts.createDraft(alice, { blogId, title: 'H', bodyMd: 'x' });
    await rejection(
      h.services.posts.requestReview(principal, second.post.id, {
        revisionId: second.revision.id,
      }),
    );
    expect((await h.services.agentQuotas.usage(alice)).used).toMatchObject({
      drafts: 1,
      reviews: 1,
    });
  });

  it('does not count work a background batch does for the agent', async () => {
    await h.services.settings.updateInstanceGeneral(admin, { agentDailyLimits: { drafts: 1 } });
    const batch = h.agent('alice', 'claude');
    const imported = { ...batch, batch: 'zenn_import' } as Principal;
    for (let i = 0; i < 3; i++) {
      await h.services.posts.createDraft(imported, { blogId, title: 'Z', bodyMd: 'x' });
    }
    await agentDraft(batch);
    expect((await h.services.agentQuotas.usage(alice)).used.drafts).toBe(1);
  });

  it('answers the HTTP API with 429 and Retry-After', async () => {
    const { app } = createTestApp(h);
    app.get('/api/test-rate-limit', () => {
      throw new RateLimitError({
        limit: 'daily',
        kind: 'drafts',
        scope: 'user',
        max: 1,
        used: 1,
        window_seconds: 86_400,
        retry_after: 120,
      });
    });
    const res = await app.request('/api/test-rate-limit', {}, {});
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('120');
    expect(await res.json()).toMatchObject({
      error: 'rate_limited',
      details: { limit: 'daily', kind: 'drafts', retry_after: 120 },
    });
    expect(new RateLimitError({ ...rateLimitBase, retry_after: null })).toBeInstanceOf(DomainError);
  });

  it('shows the user their own usage on /api/agents/usage (web session only)', async () => {
    await agentDraft(agent());
    const { request } = createTestApp(h);
    const res = await request('/api/agents/usage', { user: 'alice' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      windowHours: 24,
      limits: { drafts: 20 },
      used: { drafts: 1, reviews: 0 },
      byClient: { claude: { drafts: 1 } },
    });
    expect((await request('/api/agents/usage', { user: 'alice', agent: 'claude' })).status).toBe(
      403,
    );
  });
});

const rateLimitBase = {
  limit: 'daily' as const,
  scope: 'user' as const,
  max: 0,
  window_seconds: 86_400,
};

describe('burst limiter', () => {
  const connection = { userId: 'alice', clientId: 'claude' };

  it('falls back to a fixed one-minute window in KV', async () => {
    h.clock.current = new Date('2026-12-15T00:00:10Z');
    const limiter = createBurstLimiter({}, { kv: h.kv, clock: h.clock });
    for (let i = 0; i < MCP_BURST_LIMITS.writes.limit; i++) {
      expect((await limiter.take('writes', connection)).ok).toBe(true);
    }
    const refused = await limiter.take('writes', connection);
    expect(refused).toEqual({
      ok: false,
      details: {
        limit: 'burst_writes',
        scope: 'connection',
        max: 10,
        window_seconds: 60,
        retry_after: 50,
      },
    });
    // Other connections and the calls bucket are separate.
    expect((await limiter.take('writes', { ...connection, clientId: 'cursor' })).ok).toBe(true);
    expect((await limiter.take('calls', connection)).ok).toBe(true);
    h.clock.current = new Date('2026-12-15T00:01:00Z');
    expect((await limiter.take('writes', connection)).ok).toBe(true);
  });

  it('prefers the Workers Rate Limiting binding', async () => {
    const keys: string[] = [];
    let allow = true;
    const binding = {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: allow };
      },
    };
    const limiter = createBurstLimiter({ MCP_CALL_LIMITER: binding }, { kv: h.kv, clock: h.clock });
    expect((await limiter.take('calls', connection)).ok).toBe(true);
    allow = false;
    expect(await limiter.take('calls', connection)).toMatchObject({
      ok: false,
      details: { limit: 'burst_calls', max: 60, retry_after: 60 },
    });
    // The key is a hash of the connection (no raw ids), and KV was not used for this bucket.
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
    expect([...h.kv.entries.keys()].some((k) => k.startsWith('mcp-rate:calls'))).toBe(false);
  });

  it('limits nothing without a binding or KV, and warns on a public deployment', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const local = createBurstLimiter({}, { kv: null, clock: h.clock });
      expect(warn).not.toHaveBeenCalled();
      for (let i = 0; i < 100; i++) expect((await local.take('writes', connection)).ok).toBe(true);
      createBurstLimiter({}, { kv: null, clock: h.clock, publicDeployment: true });
      createBurstLimiter({}, { kv: null, clock: h.clock, publicDeployment: true });
      // Once per isolate, not once per request.
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toMatch(/MCP_WRITE_LIMITER/);
    } finally {
      warn.mockRestore();
    }

    // The daily quotas still hold without any burst limiter.
    await h.services.settings.updateInstanceGeneral(admin, { agentDailyLimits: { drafts: 3 } });
    for (let i = 0; i < 3; i++) {
      await h.services.posts.createDraft(agent(), { blogId, title: 'T', bodyMd: 'x' });
    }
    const error = await rejection(
      h.services.posts.createDraft(agent(), { blogId, title: 'T', bodyMd: 'x' }),
    );
    expect(error.rateLimit).toMatchObject({ kind: 'drafts', max: 3, used: 3 });
  });
});
