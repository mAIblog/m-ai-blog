import {
  agentPrincipal,
  createServices,
  HookBus,
  sessionPrincipal,
  type BlobStore,
  type Clock,
  type JobMessage,
  type JobQueue,
  type Principal,
  type Renderer,
  type ServiceConfig,
  type Services,
  type UserStatus,
} from '@m-ai-blog/core';
import { createRepository } from '@m-ai-blog/db';
import { createTestDatabase, insertTestUser, type TestDatabase } from '@m-ai-blog/db/testing';
import { createApp, createServer, type AppOptions } from './app.ts';
import type { PrincipalResolver } from './middleware/principal.ts';
import type { ServerEnv } from './env.ts';

// Test doubles shared by service and API tests.

export const fakeRenderer: Renderer = {
  async render(markdown) {
    return { html: `<article>${markdown}</article>`, excerpt: markdown.slice(0, 20) };
  },
};

export class MemoryBlobStore implements BlobStore {
  readonly objects = new Map<string, { bytes: Uint8Array; contentType: string | null }>();

  async put(
    key: string,
    body: ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array | string,
    options?: { contentType?: string },
  ) {
    const bytes =
      typeof body === 'string'
        ? new TextEncoder().encode(body)
        : body instanceof Uint8Array
          ? body
          : body instanceof ArrayBuffer
            ? new Uint8Array(body)
            : new Uint8Array(await new Response(body).arrayBuffer());
    this.objects.set(key, { bytes, contentType: options?.contentType ?? null });
  }

  async get(key: string) {
    const object = this.objects.get(key);
    if (!object) return null;
    return {
      key,
      size: object.bytes.byteLength,
      contentType: object.contentType,
      body: new Response(object.bytes).body as ReadableStream<Uint8Array>,
    };
  }

  async head(key: string) {
    const object = this.objects.get(key);
    return object ? { key, size: object.bytes.byteLength, contentType: object.contentType } : null;
  }

  async delete(key: string) {
    this.objects.delete(key);
  }
}

export class MemoryJobQueue implements JobQueue {
  readonly sent: Array<{ message: JobMessage; delaySeconds?: number }> = [];

  async send(message: JobMessage, options?: { delaySeconds?: number }) {
    this.sent.push({ message, delaySeconds: options?.delaySeconds });
  }

  async sendBatch(messages: JobMessage[]) {
    for (const message of messages) this.sent.push({ message });
  }
}

interface KvEntry {
  value: string;
  expiresAt: number | null;
  metadata: unknown;
}

/** In-memory KVNamespace subset used by workers-oauth-provider and the consent store. */
export class MemoryKV {
  readonly entries = new Map<string, KvEntry>();

  #live(key: string): KvEntry | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry;
  }

  async get(key: string, options?: 'text' | 'json' | { type?: 'text' | 'json' }) {
    const entry = this.#live(key);
    if (!entry) return null;
    const type = typeof options === 'string' ? options : options?.type;
    return type === 'json' ? JSON.parse(entry.value) : entry.value;
  }

  async getWithMetadata(key: string, options?: 'text' | 'json' | { type?: 'text' | 'json' }) {
    const entry = this.#live(key);
    return {
      value: entry ? await this.get(key, options) : null,
      metadata: entry?.metadata ?? null,
    };
  }

  async put(
    key: string,
    value: string,
    options: { expirationTtl?: number; expiration?: number; metadata?: unknown } = {},
  ) {
    const expiresAt = options.expirationTtl
      ? Date.now() + options.expirationTtl * 1000
      : options.expiration
        ? options.expiration * 1000
        : null;
    this.entries.set(key, { value, expiresAt, metadata: options.metadata ?? null });
  }

  async delete(key: string) {
    this.entries.delete(key);
  }

  async list(options: { prefix?: string; limit?: number; cursor?: string | null } = {}) {
    const names = [...this.entries.keys()]
      .filter((k) => k.startsWith(options.prefix ?? '') && this.#live(k))
      .toSorted();
    const start = options.cursor ? Number(options.cursor) : 0;
    const limit = options.limit ?? 1000;
    const page = names.slice(start, start + limit);
    const done = start + limit >= names.length;
    return {
      keys: page.map((name) => {
        const entry = this.entries.get(name);
        return {
          name,
          metadata: entry?.metadata ?? undefined,
          ...(entry?.expiresAt && { expiration: Math.floor(entry.expiresAt / 1000) }),
        };
      }),
      list_complete: done,
      ...(done ? {} : { cursor: String(start + limit) }),
      cacheStatus: null,
    };
  }
}

export const fakeExecutionContext = (): ExecutionContext =>
  ({
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
    props: {},
  }) as unknown as ExecutionContext;

export class FakeClock implements Clock {
  current: Date;

  constructor(start = new Date('2026-12-15T00:00:00Z')) {
    this.current = start;
  }

  now() {
    return new Date(this.current);
  }

  advanceMinutes(minutes: number) {
    this.current = new Date(this.current.getTime() + minutes * 60_000);
  }
}

export interface Harness {
  database: TestDatabase;
  services: Services;
  hooks: HookBus;
  clock: FakeClock;
  blobs: MemoryBlobStore;
  jobs: MemoryJobQueue;
  kv: MemoryKV;
  addUser(id: string, role?: 'admin' | 'member', status?: UserStatus): Principal;
  agent(userId: string, clientId?: string): Principal;
}

export function createHarness(config: Partial<ServiceConfig> = {}): Harness {
  const database = createTestDatabase();
  const hooks = new HookBus({
    onError: (_hook, error) => {
      throw error;
    },
  });
  const clock = new FakeClock();
  const blobs = new MemoryBlobStore();
  const jobs = new MemoryJobQueue();
  const kv = new MemoryKV();
  const services = createServices({
    repo: createRepository(database.db),
    renderer: fakeRenderer,
    hooks,
    clock,
    blobs,
    jobs,
    kv,
    config,
  });
  return {
    database,
    services,
    hooks,
    clock,
    blobs,
    jobs,
    kv,
    addUser(id, role = 'member', status = 'active') {
      insertTestUser(database.sqlite, { id, role });
      if (status !== 'active') {
        database.sqlite.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, id);
      }
      return sessionPrincipal(id);
    },
    agent(userId, clientId = 'test-agent') {
      return agentPrincipal(userId, clientId);
    },
  };
}

const headerPrincipal: PrincipalResolver = async (c) => {
  const userId = c.req.header('x-test-user');
  if (!userId) return null;
  // Mirrors sessionPrincipalResolver: pending and suspended accounts act as nobody.
  const user = await c.var.services.context.repo.getUser(userId);
  if (user && user.status !== 'active') return null;
  const agent = c.req.header('x-test-agent');
  return agent ? agentPrincipal(userId, agent) : sessionPrincipal(userId);
};

/**
 * Full server entry (workers-oauth-provider + Hono) on the harness, with in-memory OAuth KV.
 * Requests carry the signed-in user in x-test-user like createTestApp.
 */
export function createTestServer(
  harness: Harness,
  origin = 'http://localhost:3000',
  options: Pick<AppOptions, 'accountAuth' | 'mailer'> = {},
) {
  const kv = new MemoryKV();
  const server = createServer({
    services: () => harness.services,
    resolvePrincipal: headerPrincipal,
    ...options,
  });
  const env = { OAUTH_KV: kv, BETTER_AUTH_URL: origin } as unknown as ServerEnv;
  const handle = (request: Request) => {
    // workerd always sets Host; Node's Request does not.
    const headers = new Headers(request.headers);
    if (!headers.has('host')) headers.set('host', new URL(request.url).host);
    return server.fetch(new Request(request, { headers }), env, fakeExecutionContext());
  };
  return {
    kv,
    env,
    origin,
    handle,
    /** fetch-compatible, for MCP clients. */
    fetch: (input: string | URL | Request, init?: RequestInit) =>
      handle(input instanceof Request ? input : new Request(input, init)),
  };
}

/** Hono app wired to the harness. Principal comes from x-test-user / x-test-agent headers. */
export function createTestApp(
  harness: Harness,
  options: Pick<AppOptions, 'accountAuth' | 'mailer'> = {},
) {
  const app = createApp({
    services: () => harness.services,
    resolvePrincipal: headerPrincipal,
    ...options,
  });
  const env = {} as ServerEnv;
  return {
    app,
    request: (path: string, init: RequestInit & { user?: string; agent?: string } = {}) => {
      const headers = new Headers(init.headers);
      if (init.user) headers.set('x-test-user', init.user);
      if (init.agent) headers.set('x-test-agent', init.agent);
      if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      return app.request(path, { ...init, headers }, env);
    },
  };
}
