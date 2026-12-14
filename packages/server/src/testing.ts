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
} from '@m-ai-blog/core';
import { createRepository } from '@m-ai-blog/db';
import { createTestDatabase, insertTestUser, type TestDatabase } from '@m-ai-blog/db/testing';
import { createApp } from './app.ts';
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
  addUser(id: string, role?: 'admin' | 'member'): Principal;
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
  const services = createServices({
    repo: createRepository(database.db),
    renderer: fakeRenderer,
    hooks,
    clock,
    blobs,
    jobs,
    config,
  });
  return {
    database,
    services,
    hooks,
    clock,
    blobs,
    jobs,
    addUser(id, role = 'member') {
      insertTestUser(database.sqlite, { id, role });
      return sessionPrincipal(id);
    },
    agent(userId, clientId = 'test-agent') {
      return agentPrincipal(userId, clientId);
    },
  };
}

/** Hono app wired to the harness. Principal comes from x-test-user / x-test-agent headers. */
export function createTestApp(harness: Harness) {
  const app = createApp({
    services: () => harness.services,
    resolvePrincipal: async (c) => {
      const userId = c.req.header('x-test-user');
      if (!userId) return null;
      const agent = c.req.header('x-test-agent');
      return agent ? agentPrincipal(userId, agent) : sessionPrincipal(userId);
    },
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
