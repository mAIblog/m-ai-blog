import type { PluginMigration } from '@m-ai-blog/plugin-sdk';

export const migrations: PluginMigration[] = [
  {
    id: '0001_post_locales',
    statements: [
      `CREATE TABLE IF NOT EXISTS i18n_post_locales (
        post_id TEXT PRIMARY KEY NOT NULL,
        blog_id TEXT NOT NULL,
        locale TEXT NOT NULL,
        translation_group_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`,
      'CREATE UNIQUE INDEX IF NOT EXISTS i18n_post_locales_group_locale ON i18n_post_locales (translation_group_id, locale)',
      'CREATE INDEX IF NOT EXISTS i18n_post_locales_blog ON i18n_post_locales (blog_id)',
    ],
  },
];
