import type { Id } from '../domain.ts';

export type SiteAssetKind = 'logo' | 'logo_dark' | 'favicon' | 'ogp' | 'theme';

export interface SiteSettingsRecord {
  name: string;
  tagline: string | null;
  logoAssetId: Id | null;
  /** Shown instead of the logo in dark mode; only used while logoAssetId is set too. */
  logoDarkAssetId: Id | null;
  faviconAssetId: Id | null;
  ogpAssetId: Id | null;
  activeThemeId: string;
  allowBlogAppearanceOverride: boolean;
  /** Markdown; null means the page is not published. */
  termsMarkdown: string | null;
  termsUpdatedAt: Date | null;
  privacyMarkdown: string | null;
  privacyUpdatedAt: Date | null;
  /** The instance operator's contact form is enabled (open only with Turnstile keys too). */
  contactEnabled: boolean;
}

export interface ThemeRecord {
  id: string;
  name: string;
  version: string;
  manifestJson: unknown;
  sourceCss: string;
  css: string;
  assetPrefix: string;
  importedByUserId: Id | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SiteAssetRecord {
  id: Id;
  kind: SiteAssetKind;
  themeId: string | null;
  path: string | null;
  r2Key: string;
  mime: string;
  size: number;
  createdAt: Date;
}

export interface BlogAppearanceRecord {
  title: string;
  accentColor: string | null;
  headerImageAssetId: Id | null;
  iconAssetId: Id | null;
  /** Shown instead of the icon in dark mode; only used while iconAssetId is set too. */
  iconDarkAssetId: Id | null;
}

/** Persistence for site settings, themes and blog appearance (design §6.1). */
export interface SiteRepository {
  getSiteSettings(): Promise<SiteSettingsRecord>;
  updateSiteSettings(patch: Partial<SiteSettingsRecord>): Promise<SiteSettingsRecord>;

  listThemes(): Promise<ThemeRecord[]>;
  getTheme(id: string): Promise<ThemeRecord | null>;
  /** Inserts or replaces the theme row (assets are managed separately). */
  saveTheme(input: Omit<ThemeRecord, 'createdAt' | 'updatedAt'>): Promise<ThemeRecord>;
  deleteTheme(id: string): Promise<void>;

  insertSiteAsset(
    input: Omit<SiteAssetRecord, 'id' | 'createdAt'> & { uploadedByUserId: Id | null },
  ): Promise<SiteAssetRecord>;
  getSiteAsset(id: Id): Promise<SiteAssetRecord | null>;
  getSiteAssetByKey(key: string): Promise<SiteAssetRecord | null>;
  listThemeAssets(themeId: string): Promise<SiteAssetRecord[]>;
  deleteSiteAssets(ids: Id[]): Promise<void>;

  getBlogAppearance(blogId: Id): Promise<BlogAppearanceRecord | null>;
  updateBlogAppearance(
    blogId: Id,
    patch: Partial<BlogAppearanceRecord>,
  ): Promise<BlogAppearanceRecord>;
}
