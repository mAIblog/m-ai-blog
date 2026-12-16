import { eq, inArray } from 'drizzle-orm';
import { DomainError, type SiteRepository, type SiteSettingsRecord } from '@m-ai-blog/core';
import * as schema from './schema/index.ts';
import type { AnyDatabase } from './repository.ts';

const { blogs, instanceSettings, siteAssets, themes } = schema;

const toSite = (row: typeof instanceSettings.$inferSelect): SiteSettingsRecord => ({
  name: row.name,
  tagline: row.tagline,
  logoAssetId: row.logoAssetId,
  logoDarkAssetId: row.logoDarkAssetId,
  faviconAssetId: row.faviconAssetId,
  ogpAssetId: row.ogpAssetId,
  activeThemeId: row.activeThemeId,
  allowBlogAppearanceOverride: row.allowBlogAppearanceOverride,
  termsMarkdown: row.termsMarkdown,
  termsUpdatedAt: row.termsUpdatedAt,
  privacyMarkdown: row.privacyMarkdown,
  privacyUpdatedAt: row.privacyUpdatedAt,
  contactEnabled: row.contactEnabled,
});

const siteAssetColumns = {
  id: siteAssets.id,
  kind: siteAssets.kind,
  themeId: siteAssets.themeId,
  path: siteAssets.path,
  r2Key: siteAssets.r2Key,
  mime: siteAssets.mime,
  size: siteAssets.size,
  createdAt: siteAssets.createdAt,
};

const appearanceColumns = {
  title: blogs.title,
  accentColor: blogs.accentColor,
  headerImageAssetId: blogs.headerImageAssetId,
  iconAssetId: blogs.iconAssetId,
  iconDarkAssetId: blogs.iconDarkAssetId,
};

export function createSiteRepository(db: AnyDatabase): SiteRepository {
  const settingsRow = async () => {
    const rows = await db
      .select()
      .from(instanceSettings)
      .where(eq(instanceSettings.id, 1))
      .limit(1);
    if (rows[0]) return rows[0];
    await db.insert(instanceSettings).values({ id: 1 }).onConflictDoNothing();
    const again = await db
      .select()
      .from(instanceSettings)
      .where(eq(instanceSettings.id, 1))
      .limit(1);
    if (!again[0]) throw new DomainError('not_found', 'instance settings not found');
    return again[0];
  };

  return {
    async getSiteSettings() {
      return toSite(await settingsRow());
    },

    async updateSiteSettings(patch) {
      await settingsRow();
      if (Object.keys(patch).length === 0) return toSite(await settingsRow());
      const rows = await db
        .update(instanceSettings)
        .set(patch)
        .where(eq(instanceSettings.id, 1))
        .returning();
      return toSite(rows[0]!);
    },

    async listThemes() {
      return db.select().from(themes).orderBy(themes.name);
    },

    async getTheme(id) {
      const rows = await db.select().from(themes).where(eq(themes.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async saveTheme(input) {
      const rows = await db
        .insert(themes)
        .values(input)
        .onConflictDoUpdate({
          target: themes.id,
          set: {
            name: input.name,
            version: input.version,
            manifestJson: input.manifestJson,
            sourceCss: input.sourceCss,
            css: input.css,
            assetPrefix: input.assetPrefix,
            importedByUserId: input.importedByUserId,
            updatedAt: new Date(),
          },
        })
        .returning();
      return rows[0]!;
    },

    async deleteTheme(id) {
      await db.delete(themes).where(eq(themes.id, id));
    },

    async insertSiteAsset(input) {
      const rows = await db.insert(siteAssets).values(input).returning(siteAssetColumns);
      return rows[0]!;
    },

    async getSiteAsset(id) {
      const rows = await db
        .select(siteAssetColumns)
        .from(siteAssets)
        .where(eq(siteAssets.id, id))
        .limit(1);
      return rows[0] ?? null;
    },

    async getSiteAssetByKey(key) {
      const rows = await db
        .select(siteAssetColumns)
        .from(siteAssets)
        .where(eq(siteAssets.r2Key, key))
        .limit(1);
      return rows[0] ?? null;
    },

    async listThemeAssets(themeId) {
      return db.select(siteAssetColumns).from(siteAssets).where(eq(siteAssets.themeId, themeId));
    },

    async deleteSiteAssets(ids) {
      if (ids.length === 0) return;
      await db.delete(siteAssets).where(inArray(siteAssets.id, ids));
    },

    async getBlogAppearance(blogId) {
      const rows = await db
        .select(appearanceColumns)
        .from(blogs)
        .where(eq(blogs.id, blogId))
        .limit(1);
      return rows[0] ?? null;
    },

    async updateBlogAppearance(blogId, patch) {
      const rows =
        Object.keys(patch).length === 0
          ? await db.select(appearanceColumns).from(blogs).where(eq(blogs.id, blogId)).limit(1)
          : await db
              .update(blogs)
              .set(patch)
              .where(eq(blogs.id, blogId))
              .returning(appearanceColumns);
      if (!rows[0]) throw new DomainError('not_found', 'blog not found');
      return rows[0];
    },
  };
}
