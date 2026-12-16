import type {
  AnyAgentTool,
  FederationPort,
  GateDecision,
  GateName,
  GatePayloads,
  HookName,
  HookPayloads,
  PostMetaPort,
  Principal,
  Services,
  TranslationPort,
} from '@m-ai-blog/core';
import type { FenceRenderer, MarkdownPlugin } from '@m-ai-blog/markdown';
import type { z } from 'zod';
import type { MessageCatalog } from './messages.ts';

/** SQL access for a plugin's own tables (D1 in production, node:sqlite in tests). */
export interface PluginDatabase {
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  first<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
}

/** One migration of a plugin's own tables; applied once, in array order. */
export interface PluginMigration {
  /** Unique within the plugin, e.g. '0001_init'. Never rename an applied migration. */
  id: string;
  /** One statement per entry (D1 runs prepared statements one at a time). */
  statements: string[];
}

export interface PluginJobOptions {
  delaySeconds?: number;
}

export interface PluginContext<Settings = unknown> {
  plugin: { name: string; version: string };
  /** Platform bindings (the Cloudflare `env`); look up optional bindings defensively. */
  env: Record<string, unknown>;
  services: Services;
  db: PluginDatabase;
  /** Canonical public origin of the instance, when configured. */
  origin: string | null;
  /** Current settings, parsed with the plugin's schema (defaults applied). */
  settings(): Promise<Settings>;
  jobs: {
    /** Runs `jobs[job]` later through the instance queue (inline when there is no queue). */
    enqueue(job: string, payload: unknown, options?: PluginJobOptions): Promise<void>;
  };
}

/** Bindings of a plugin's Hono sub-app: `new Hono<{ Bindings: PluginRequestEnv }>()`. */
export interface PluginRequestEnv {
  /** The signed-in principal of the request, or null. */
  principal(): Promise<Principal | null>;
  waitUntil(promise: Promise<unknown>): void;
}

export interface PluginApp {
  fetch(request: Request, env: PluginRequestEnv): Response | Promise<Response>;
}

export interface PluginRoutes<Settings> {
  /** Absolute path prefixes served by the plugin; /api/plugins/<name> is always included. */
  paths?: string[];
  /**
   * Extra requests the plugin wants to see first (e.g. content negotiation on public pages).
   * A 404 from the plugin hands the request back to the regular handler.
   */
  match?(request: Request): boolean;
  /** Builds the sub-app (a Hono app); called once per environment. */
  app(ctx: PluginContext<Settings>): PluginApp | Promise<PluginApp>;
}

export interface PluginQueueMessage {
  body: unknown;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface PluginQueue<Settings> {
  /** Whether a batch of the named platform queue belongs to this plugin. */
  handles(queueName: string): boolean;
  process(
    batch: { queue: string; messages: readonly PluginQueueMessage[] },
    ctx: PluginContext<Settings>,
  ): Promise<void>;
}

/** A settings form in the instance admin; fields come from `settingsSchema`. */
export interface AdminPanel {
  id: string;
  title: string;
  description?: string;
  /** Keys of the settings object shown in this panel (default: all). */
  fields?: string[];
}

export type PluginHooks<Settings> = {
  [K in HookName]?: (
    payload: HookPayloads[K],
    ctx: PluginContext<Settings>,
  ) => void | Promise<void>;
} & {
  [K in GateName]?: (
    payload: GatePayloads[K],
    ctx: PluginContext<Settings>,
  ) => GateDecision | Promise<GateDecision>;
};

/** Core ports a plugin can provide. */
export interface PluginPorts {
  federation?: FederationPort;
  /** Translation groups of posts (i18n). */
  translations?: TranslationPort;
  /** Per-post presentation: canonical URL elsewhere, withheld posts listed in feeds. */
  postMeta?: PostMetaPort;
}

export interface PluginDefinition<Schema extends z.ZodType = z.ZodType> {
  /** Lower-case id: letters, digits and dashes. */
  name: string;
  version: string;
  title?: string;
  description?: string;
  /** State before an admin touches it (default false). */
  defaultEnabled?: boolean;
  /** zod object schema of the settings; every field needs a default. */
  settingsSchema?: Schema;
  /** After-hooks and gates of the core HookBus. */
  hooks?: PluginHooks<z.output<Schema>>;
  /** Hono sub-app mounted into the server. */
  routes?: PluginRoutes<z.output<Schema>>;
  /** SQL for the plugin's own tables. */
  migrations?: PluginMigration[];
  /** Extra MCP tools (core AgentToolRegistry); a function when they need the plugin context. */
  mcpTools?: AnyAgentTool[] | ((ctx: PluginContext<z.output<Schema>>) => AnyAgentTool[]);
  /** markdown-it plugins applied after the built-in ones. */
  markdown?: MarkdownPlugin[];
  /** Asynchronous renderers for fenced blocks of particular languages (diagrams and the like). */
  fences?: FenceRenderer[];
  adminPanels?: AdminPanel[];
  /**
   * UI strings by locale (extension point; the site UI itself is Japanese only for now).
   * Merged across enabled plugins by PluginRuntime.messages().
   */
  messages?: MessageCatalog;
  /** Handlers for `ctx.jobs.enqueue`. */
  jobs?: Record<string, (payload: unknown, ctx: PluginContext<z.output<Schema>>) => Promise<void>>;
  /** A dedicated platform queue (e.g. the federation delivery queue). */
  queue?: PluginQueue<z.output<Schema>>;
  /** Implementations of core ports. */
  ports?(ctx: PluginContext<z.output<Schema>>): PluginPorts;
}

// oxlint-disable-next-line typescript/no-explicit-any
export type AnyPlugin = PluginDefinition<any>;

export interface MaiConfig {
  /** Native plugins built into this deployment (design §6). */
  plugins: AnyPlugin[];
}

export interface SettingsField {
  key: string;
  label: string;
  description: string | null;
  type: 'boolean' | 'number' | 'string' | 'text' | 'select' | 'string-list';
  options?: string[];
  min?: number;
  max?: number;
}

export interface PluginInfo {
  name: string;
  version: string;
  title: string;
  description: string | null;
  enabled: boolean;
  settings: Record<string, unknown>;
  panels: Array<{ id: string; title: string; description: string | null; fields: SettingsField[] }>;
  provides: {
    hooks: string[];
    routes: string[];
    mcpTools: string[];
    markdown: number;
    migrations: number;
  };
}
