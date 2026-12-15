import { definePlugin, type PluginContext } from '@m-ai-blog/plugin-sdk';
import { createTranslationTools } from './mcp.ts';
import { migrations } from './migrations.ts';
import { I18nService } from './service.ts';
import { PLUGIN_NAME, PLUGIN_VERSION, settingsSchema, type I18nSettings } from './settings.ts';

const services = new WeakMap<PluginContext<I18nSettings>, I18nService>();

const serviceOf = (ctx: PluginContext<I18nSettings>): I18nService => {
  let service = services.get(ctx);
  if (!service) {
    service = new I18nService(ctx);
    services.set(ctx, service);
  }
  return service;
};

/**
 * Translated versions of posts (design §6, §8 Phase 4). Each language version is an ordinary
 * post (same revision and approval flow) tied to its source by a translation group.
 */
export const i18n = definePlugin({
  name: PLUGIN_NAME,
  version: PLUGIN_VERSION,
  title: '多言語 (i18n)',
  description:
    '記事の翻訳バージョンを作り、公開ページに言語の切り替えと hreflang を出します。翻訳バージョンも通常の記事と同じく承認を経て公開されます。',
  defaultEnabled: true,
  settingsSchema,
  migrations,
  mcpTools: (ctx) => createTranslationTools(async () => serviceOf(ctx)),
  hooks: {
    'post:afterDelete': async ({ post, reason }, ctx) => {
      if (reason === 'deleted') await serviceOf(ctx).store.remove(post.id);
    },
  },
  routes: {
    app: async (ctx) => (await import('./routes.ts')).createRoutes(ctx, serviceOf(ctx)),
  },
  ports: (ctx) => ({
    translations: {
      versionsOf: (postId) => serviceOf(ctx).versionsOf(postId),
      listGroups: () => serviceOf(ctx).listGroups(),
    },
  }),
  messages: {
    ja: { 'i18n.languages': '言語', 'i18n.createTranslation': '翻訳バージョンを作成' },
    en: { 'i18n.languages': 'Languages', 'i18n.createTranslation': 'Create a translation' },
  },
});

export default i18n;
export { normalizeLocale } from './locales.ts';
export { settingsSchema, type I18nSettings } from './settings.ts';
