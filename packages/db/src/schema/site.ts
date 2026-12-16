import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { createdAt, id, updatedAt } from './_columns.ts';
import { users } from './auth.ts';

// Imported themes (built-in themes live in code, packages/theme).
export const themes = sqliteTable('themes', {
  id: text().primaryKey(),
  name: text().notNull(),
  version: text().notNull(),
  manifestJson: text({ mode: 'json' }).notNull(),
  // theme.css as authored (export only) and sanitized (served)
  sourceCss: text().notNull().default(''),
  css: text().notNull().default(''),
  // R2 key prefix of this import's assets; changes on every re-import
  assetPrefix: text().notNull(),
  importedByUserId: text().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// Instance-level files: logo (light / dark) / favicon / OGP image and theme assets. Not tied to a blog.
export const siteAssets = sqliteTable(
  'site_assets',
  {
    id: id(),
    kind: text({ enum: ['logo', 'logo_dark', 'favicon', 'ogp', 'theme'] }).notNull(),
    themeId: text().references(() => themes.id, { onDelete: 'cascade' }),
    path: text(),
    r2Key: text().notNull().unique(),
    mime: text().notNull(),
    size: integer().notNull(),
    uploadedByUserId: text().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('site_assets_theme_id_idx').on(t.themeId)],
);
