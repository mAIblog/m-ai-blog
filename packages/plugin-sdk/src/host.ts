import {
  DomainError,
  type AnyAgentTool,
  type FederationPort,
  type GateName,
  type HookName,
  type PostMetaPort,
  type Principal,
  type Services,
  type TranslationPort,
} from '@m-ai-blog/core';
import type { FenceRenderer, MarkdownPlugin } from '@m-ai-blog/markdown';
import { applyPluginMigrations } from './database.ts';
import { mergeMessages, type MessageCatalog } from './messages.ts';
import { settingsPanels } from './schema-form.ts';
import type {
  AnyPlugin,
  PluginApp,
  PluginContext,
  PluginDatabase,
  PluginInfo,
  PluginQueueMessage,
} from './types.ts';

const GATES: ReadonlySet<string> = new Set<GateName>(['post:beforePublish']);
const STATE_TTL_MS = 5000;

export type PluginRouteMatch = 'path' | 'soft' | null;

export interface PluginBinding {
  env: Record<string, unknown>;
  db: PluginDatabase;
  services: Services;
  origin: string | null;
}

export interface PluginRequestOptions {
  principal(): Promise<Principal | null>;
  waitUntil?(promise: Promise<unknown>): void;
}

interface PluginState {
  enabled: boolean;
  settings: Record<string, unknown>;
}

const federationDisabled = (): DomainError =>
  new DomainError('invalid_state', 'federation is not enabled on this instance', {
    reason: 'federation_disabled',
  });

const mcpToolsOf = (plugin: AnyPlugin, ctx: PluginContext): AnyAgentTool[] =>
  typeof plugin.mcpTools === 'function' ? plugin.mcpTools(ctx) : (plugin.mcpTools ?? []);

/** The plugins built into a deployment (from mai.config.ts). Environment independent. */
export class PluginHost {
  readonly plugins: readonly AnyPlugin[];

  constructor(plugins: readonly AnyPlugin[] = []) {
    const names = new Set<string>();
    for (const plugin of plugins) {
      if (names.has(plugin.name)) throw new Error(`plugin listed twice: ${plugin.name}`);
      names.add(plugin.name);
    }
    this.plugins = plugins;
  }

  static pathsOf(plugin: AnyPlugin): string[] {
    return plugin.routes ? [`/api/plugins/${plugin.name}`, ...(plugin.routes.paths ?? [])] : [];
  }

  /** Which plugin (if any) wants the request; does not look at the enabled state. */
  match(request: Request): { plugin: AnyPlugin; kind: Exclude<PluginRouteMatch, null> } | null {
    const { pathname } = new URL(request.url);
    for (const plugin of this.plugins) {
      const hit = PluginHost.pathsOf(plugin).some(
        (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
      );
      if (hit) return { plugin, kind: 'path' };
    }
    for (const plugin of this.plugins) {
      if (plugin.routes?.match?.(request)) return { plugin, kind: 'soft' };
    }
    return null;
  }

  handlesQueue(queueName: string): boolean {
    return this.plugins.some((plugin) => plugin.queue?.handles(queueName));
  }

  /** Connects the plugins to one environment's services (hooks, MCP tools, ports). */
  bind(binding: PluginBinding): PluginRuntime {
    return new PluginRuntime(this, binding);
  }
}

/** The plugins bound to one environment (one D1 database / set of services). */
export class PluginRuntime {
  readonly host: PluginHost;
  readonly #binding: PluginBinding;
  readonly #contexts = new Map<string, PluginContext>();
  readonly #apps = new Map<string, Promise<PluginApp>>();
  #ready: Promise<void> | null = null;
  #state: { at: number; value: Map<string, PluginState> } | null = null;

  constructor(host: PluginHost, binding: PluginBinding) {
    this.host = host;
    this.#binding = binding;
    this.#attach();
  }

  /** Creates the plugin tables and applies pending plugin migrations (once per runtime). */
  ready(): Promise<void> {
    this.#ready ??= applyPluginMigrations(this.#binding.db, [...this.host.plugins]).then(
      () => undefined,
      (error: unknown) => {
        this.#ready = null;
        throw error;
      },
    );
    return this.#ready;
  }

  #plugin(name: string): AnyPlugin {
    const plugin = this.host.plugins.find((p) => p.name === name);
    if (!plugin) throw new DomainError('not_found', 'plugin not found');
    return plugin;
  }

  #parseSettings(plugin: AnyPlugin, raw: unknown): Record<string, unknown> {
    if (!plugin.settingsSchema) return {};
    const parsed = plugin.settingsSchema.safeParse(raw ?? {});
    if (parsed.success) return parsed.data as Record<string, unknown>;
    // Stored settings no longer fit the schema (plugin upgrade): fall back to defaults.
    const defaults = plugin.settingsSchema.safeParse({});
    return defaults.success ? (defaults.data as Record<string, unknown>) : {};
  }

  async #states(): Promise<Map<string, PluginState>> {
    const now = Date.now();
    if (this.#state && now - this.#state.at < STATE_TTL_MS) return this.#state.value;
    await this.ready();
    const rows = await this.#binding.db.all<{
      name: string;
      enabled: number | null;
      settings_json: string | null;
    }>('SELECT name, enabled, settings_json FROM plugin_state');
    const stored = new Map(rows.map((row) => [row.name, row]));
    const value = new Map<string, PluginState>();
    for (const plugin of this.host.plugins) {
      const row = stored.get(plugin.name);
      let raw: unknown = {};
      if (row?.settings_json) {
        try {
          raw = JSON.parse(row.settings_json);
        } catch {
          raw = {};
        }
      }
      value.set(plugin.name, {
        enabled:
          row?.enabled === null || row?.enabled === undefined
            ? (plugin.defaultEnabled ?? false)
            : row.enabled === 1,
        settings: this.#parseSettings(plugin, raw),
      });
    }
    this.#state = { at: now, value };
    return value;
  }

  async isEnabled(name: string): Promise<boolean> {
    return (await this.#states()).get(name)?.enabled ?? false;
  }

  context(plugin: AnyPlugin): PluginContext {
    let ctx = this.#contexts.get(plugin.name);
    if (!ctx) {
      const { env, db, services, origin } = this.#binding;
      ctx = {
        plugin: { name: plugin.name, version: plugin.version },
        env,
        services,
        db,
        origin,
        settings: async () => (await this.#states()).get(plugin.name)?.settings ?? {},
        jobs: {
          enqueue: async (job, payload, options) => {
            const queue = services.context.jobs;
            if (!queue) {
              await this.runJob({ plugin: plugin.name, job, payload });
              return;
            }
            await queue.send(
              { type: 'plugin.job', plugin: plugin.name, job, payload },
              options?.delaySeconds ? { delaySeconds: options.delaySeconds } : undefined,
            );
          },
        },
      };
      this.#contexts.set(plugin.name, ctx);
    }
    return ctx;
  }

  #attach(): void {
    const { services } = this.#binding;
    const bus = services.context.hooks;
    for (const plugin of this.host.plugins) {
      const ctx = this.context(plugin);
      for (const [name, handler] of Object.entries(plugin.hooks ?? {})) {
        if (!handler) continue;
        if (GATES.has(name)) {
          bus.gate(name as GateName, async (payload) => {
            if (!(await this.isEnabled(plugin.name))) return undefined;
            return (handler as (p: unknown, c: PluginContext) => ReturnType<typeof handler>)(
              payload,
              ctx,
            ) as never;
          });
        } else {
          bus.on(name as HookName, async (payload) => {
            if (!(await this.isEnabled(plugin.name))) return;
            await (handler as (p: unknown, c: PluginContext) => unknown)(payload, ctx);
          });
        }
      }
      for (const tool of mcpToolsOf(plugin, ctx)) {
        services.agentTools.register({
          ...tool,
          handler: async (input: never, toolCtx) => {
            if (!(await this.isEnabled(plugin.name))) {
              throw new DomainError('forbidden', `plugin ${plugin.name} is disabled`, {
                reason: 'plugin_disabled',
              });
            }
            return tool.handler(input, toolCtx);
          },
        });
      }
      const ports = plugin.ports?.(ctx);
      if (ports?.federation && !services.context.federation) {
        services.context.federation = this.#guardFederation(plugin, ports.federation);
      }
      if (ports?.translations && !services.context.translations) {
        const port = ports.translations;
        services.context.translations = {
          versionsOf: async (postId) =>
            (await this.isEnabled(plugin.name)) ? port.versionsOf(postId) : [],
          listGroups: async () =>
            (await this.isEnabled(plugin.name)) ? ((await port.listGroups?.()) ?? []) : [],
        } satisfies TranslationPort;
      }
      if (ports?.postMeta && !services.context.postMeta) {
        const port = ports.postMeta;
        services.context.postMeta = {
          canonicalUrlOf: async (postId) =>
            (await this.isEnabled(plugin.name)) ? port.canonicalUrlOf(postId) : null,
          feedListedPostIds: async (query) =>
            (await this.isEnabled(plugin.name)) ? port.feedListedPostIds(query) : [],
          externalCanonicalPostIds: async () =>
            (await this.isEnabled(plugin.name))
              ? ((await port.externalCanonicalPostIds?.()) ?? [])
              : [],
        } satisfies PostMetaPort;
      }
    }
  }

  /** While the providing plugin is disabled the port answers like "no federation". */
  #guardFederation(plugin: AnyPlugin, port: FederationPort): FederationPort {
    const enabled = () => this.isEnabled(plugin.name);
    return {
      resolveActor: async (query) => {
        if (!(await enabled())) throw federationDisabled();
        return port.resolveActor(query);
      },
      sendFollow: async (input) => {
        if (!(await enabled())) throw federationDisabled();
        return port.sendFollow(input);
      },
      sendUnfollow: async (input) => {
        if (await enabled()) await port.sendUnfollow(input);
      },
      listFollowers: async (actorId, options) =>
        (await enabled()) ? port.listFollowers(actorId, options) : [],
      countFollowers: async (actorId) => ((await enabled()) ? port.countFollowers(actorId) : 0),
      listSyndicatedArticles: async (orgActorId, options) =>
        (await enabled()) ? port.listSyndicatedArticles(orgActorId, options) : [],
      getSyndicatedArticle: async (orgActorId, id) =>
        (await enabled()) ? port.getSyndicatedArticle(orgActorId, id) : null,
      countReactions: async (postId) =>
        (await enabled()) ? port.countReactions(postId) : { likes: 0, announces: 0, emojis: {} },
      removeBlockedFollowers: async (input) =>
        (await enabled()) ? port.removeBlockedFollowers(input) : 0,
    };
  }

  /** UI message catalogs of the enabled plugins, merged in plugin order. */
  async messages(): Promise<MessageCatalog> {
    const states = await this.#states();
    return mergeMessages(
      ...this.host.plugins.map((p) => (states.get(p.name)?.enabled ? p.messages : undefined)),
    );
  }

  /** markdown-it plugins of the enabled plugins. */
  async markdownPlugins(): Promise<MarkdownPlugin[]> {
    const withMarkdown = this.host.plugins.filter((p) => (p.markdown?.length ?? 0) > 0);
    if (withMarkdown.length === 0) return [];
    const states = await this.#states();
    return withMarkdown.flatMap((p) => (states.get(p.name)?.enabled ? (p.markdown ?? []) : []));
  }

  /** Fence renderers of the enabled plugins. */
  async fenceRenderers(): Promise<FenceRenderer[]> {
    const withFences = this.host.plugins.filter((p) => (p.fences?.length ?? 0) > 0);
    if (withFences.length === 0) return [];
    const states = await this.#states();
    return withFences.flatMap((p) => (states.get(p.name)?.enabled ? (p.fences ?? []) : []));
  }

  /**
   * Lets the matching plugin answer the request. null: no enabled plugin took it (or it
   * answered 404), so the regular handler should continue.
   */
  async handleRequest(request: Request, options: PluginRequestOptions): Promise<Response | null> {
    const hit = this.host.match(request);
    if (!hit?.plugin.routes) return null;
    if (!(await this.isEnabled(hit.plugin.name))) return null;
    let app = this.#apps.get(hit.plugin.name);
    if (!app) {
      app = Promise.resolve(hit.plugin.routes.app(this.context(hit.plugin)));
      this.#apps.set(hit.plugin.name, app);
      app.catch(() => this.#apps.delete(hit.plugin.name));
    }
    const response = await (
      await app
    ).fetch(request, {
      principal: () => options.principal(),
      waitUntil: (promise) => options.waitUntil?.(promise),
    });
    return response.status === 404 ? null : response;
  }

  async runJob(message: { plugin: string; job: string; payload: unknown }): Promise<void> {
    const plugin = this.host.plugins.find((p) => p.name === message.plugin);
    const handler = plugin?.jobs?.[message.job];
    if (!plugin || !handler) {
      console.warn('unknown plugin job', message.plugin, message.job);
      return;
    }
    if (!(await this.isEnabled(plugin.name))) return;
    await handler(message.payload, this.context(plugin));
  }

  /** Processes a batch of a plugin-owned platform queue; false when no plugin owns it. */
  async handleQueue(batch: {
    queue: string;
    messages: readonly PluginQueueMessage[];
  }): Promise<boolean> {
    const plugin = this.host.plugins.find((p) => p.queue?.handles(batch.queue));
    if (!plugin?.queue) return false;
    if (!(await this.isEnabled(plugin.name))) {
      // Keep the messages until the plugin is enabled again or they expire.
      for (const message of batch.messages) message.retry({ delaySeconds: 300 });
      return true;
    }
    await plugin.queue.process(batch, this.context(plugin));
    return true;
  }

  /** Admin view of every plugin. */
  async describe(): Promise<PluginInfo[]> {
    const states = await this.#states();
    return this.host.plugins.map((plugin) => {
      const state = states.get(plugin.name);
      return {
        name: plugin.name,
        version: plugin.version,
        title: plugin.title ?? plugin.name,
        description: plugin.description ?? null,
        enabled: state?.enabled ?? false,
        settings: state?.settings ?? {},
        panels: settingsPanels(plugin),
        provides: {
          hooks: Object.keys(plugin.hooks ?? {}),
          routes: PluginHost.pathsOf(plugin),
          mcpTools: mcpToolsOf(plugin, this.context(plugin)).map((t) => t.name),
          markdown: (plugin.markdown?.length ?? 0) + (plugin.fences?.length ?? 0),
          migrations: plugin.migrations?.length ?? 0,
        },
      };
    });
  }

  /** Enables / disables a plugin or replaces its settings (validated with its schema). */
  async update(
    name: string,
    patch: { enabled?: boolean; settings?: Record<string, unknown> },
  ): Promise<PluginInfo> {
    const plugin = this.#plugin(name);
    const current = (await this.#states()).get(name);
    let settings = current?.settings ?? {};
    if (patch.settings !== undefined) {
      if (!plugin.settingsSchema) {
        throw new DomainError('validation', 'this plugin has no settings');
      }
      const parsed = plugin.settingsSchema.safeParse(patch.settings);
      if (!parsed.success) {
        throw new DomainError('validation', 'invalid plugin settings', {
          issues: (parsed.error.issues as Array<{ path: PropertyKey[]; message: string }>).map(
            (issue) => ({ path: issue.path.join('.'), message: issue.message }),
          ),
        });
      }
      settings = parsed.data as Record<string, unknown>;
    }
    const enabled = patch.enabled ?? current?.enabled ?? plugin.defaultEnabled ?? false;
    await this.#binding.db.run(
      `INSERT INTO plugin_state (name, enabled, settings_json, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET enabled = excluded.enabled,
         settings_json = excluded.settings_json, updated_at = excluded.updated_at`,
      [name, enabled ? 1 : 0, JSON.stringify(settings), Date.now()],
    );
    this.#state = null;
    const info = (await this.describe()).find((p) => p.name === name);
    if (!info) throw new DomainError('not_found', 'plugin not found');
    return info;
  }
}
