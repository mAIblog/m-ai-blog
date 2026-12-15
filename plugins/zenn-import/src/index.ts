import { definePlugin, type PluginContext } from '@m-ai-blog/plugin-sdk';
import { SafeFetcher, type FetchLike, type UrlValidator } from './fetcher.ts';
import { createImportTools } from './mcp.ts';
import { migrations } from './migrations.ts';
import { ZennImportService } from './service.ts';
import {
  PLUGIN_NAME,
  PLUGIN_VERSION,
  settingsSchema,
  type ZennImportSettings,
} from './settings.ts';

export interface ZennImportOptions {
  /** Outgoing fetch (tests mock it). */
  fetch?: FetchLike;
  /** Public-address check of every destination (default: Fedify's validatePublicUrl). */
  validateUrl?: UrlValidator;
}

const defaultValidator: UrlValidator = async (url) => {
  const { validatePublicUrl } = await import('@fedify/vocab-runtime');
  await validatePublicUrl(url);
};

function payloadJobId(payload: unknown): string | null {
  const id = (payload as { jobId?: unknown } | null)?.jobId;
  return typeof id === 'string' ? id : null;
}

/** The Zenn importer with its outgoing requests configurable (tests). */
export function createZennImportPlugin(options: ZennImportOptions = {}) {
  const services = new WeakMap<PluginContext<ZennImportSettings>, ZennImportService>();
  const serviceOf = (ctx: PluginContext<ZennImportSettings>): ZennImportService => {
    let service = services.get(ctx);
    if (!service) {
      service = new ZennImportService(
        ctx,
        new SafeFetcher({
          ...(options.fetch && { fetch: options.fetch }),
          validate: options.validateUrl ?? defaultValidator,
        }),
      );
      services.set(ctx, service);
    }
    return service;
  };

  return definePlugin({
    name: PLUGIN_NAME,
    version: PLUGIN_VERSION,
    title: 'Zenn から取り込み',
    description:
      'Zenn の記事を取り込みます (GitHub 連携リポジトリ / zip / Zenn のユーザー名 / Markdown ファイル)。公開済みの記事は承認待ちで作られ、承認しても既定ではほかのサーバーと RSS に配信しません。',
    defaultEnabled: true,
    settingsSchema,
    migrations,
    mcpTools: (ctx) => [...createImportTools(async () => serviceOf(ctx))],
    hooks: {
      'post:afterPublish': async ({ post }, ctx) => {
        await serviceOf(ctx).afterPublish(post);
      },
      'post:afterDelete': async ({ post, reason }, ctx) => {
        if (reason === 'deleted') await serviceOf(ctx).store.removeImportedPost(post.id);
      },
    },
    jobs: {
      fetch: async (payload, ctx) => {
        const jobId = payloadJobId(payload);
        if (jobId) await serviceOf(ctx).fetchBodies(jobId);
      },
      run: async (payload, ctx) => {
        const jobId = payloadJobId(payload);
        if (jobId) await serviceOf(ctx).processRun(jobId);
      },
    },
    routes: {
      app: async (ctx) => (await import('./routes.ts')).createRoutes(ctx, serviceOf(ctx)),
    },
    ports: (ctx) => ({
      postMeta: {
        canonicalUrlOf: (postId) => serviceOf(ctx).canonicalUrlOf(postId),
        feedListedPostIds: (query) => serviceOf(ctx).feedListedPostIds(query),
        externalCanonicalPostIds: () => serviceOf(ctx).externalCanonicalPostIds(),
      },
    }),
    messages: {
      ja: { 'zennImport.title': 'Zenn から取り込み' },
      en: { 'zennImport.title': 'Import from Zenn' },
    },
  });
}

export const zennImport = createZennImportPlugin();

export default zennImport;
export { settingsSchema, type ZennImportSettings } from './settings.ts';
