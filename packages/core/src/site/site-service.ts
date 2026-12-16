import { isSafeCssColor } from '@m-ai-blog/theme';
import type { Id } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import type { Principal } from '../principal.ts';
import type { BlobObject, BlobStore } from '../ports.ts';
import { ContactService } from '../contact/contact-service.ts';
import { audit } from '../services/audit.ts';
import type { ServiceContext } from '../services/context.ts';
import {
  getBlogAccess,
  loadBlog,
  requireBlogCapability,
  requireInstanceAdmin,
  requireSessionPrincipal,
} from '../services/permissions.ts';
import { LEGAL_KINDS, LEGAL_TITLES, MAX_LEGAL_LENGTH, type LegalKind } from './legal.ts';
import type { SiteAssetKind, SiteAssetRecord, SiteSettingsRecord } from './repository.ts';

export type SiteImageKind = Exclude<SiteAssetKind, 'theme'>;

export const SITE_IMAGE_KINDS: readonly SiteImageKind[] = ['logo', 'logo_dark', 'favicon', 'ogp'];

// SVG is excluded on purpose: it is served from this origin and may carry scripts.
const LOGO_MIMES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

const IMAGE_MIMES: Record<SiteImageKind, Record<string, string>> = {
  logo: LOGO_MIMES,
  logo_dark: LOGO_MIMES,
  favicon: {
    'image/png': 'png',
    'image/x-icon': 'ico',
    'image/vnd.microsoft.icon': 'ico',
    'image/webp': 'webp',
  },
  ogp: { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' },
};

const MAX_SITE_IMAGE_BYTES = 2 * 1024 * 1024;

const SETTINGS_FIELD: Record<
  SiteImageKind,
  'logoAssetId' | 'logoDarkAssetId' | 'faviconAssetId' | 'ogpAssetId'
> = {
  logo: 'logoAssetId',
  logo_dark: 'logoDarkAssetId',
  favicon: 'faviconAssetId',
  ogp: 'ogpAssetId',
};

export const siteMediaPath = (asset: Pick<SiteAssetRecord, 'r2Key'>): string =>
  `/media/${asset.r2Key}`;

export interface PublicSite {
  name: string;
  tagline: string | null;
  /** null: use the built-in mAIblog brand files. */
  logoUrl: string | null;
  /**
   * The logo for dark mode (prefers-color-scheme: dark or data-theme="dark"). null: logoUrl is
   * used in both modes. Ignored while logoUrl is null (the built-in logo has its own pair).
   */
  logoDarkUrl: string | null;
  faviconUrl: string | null;
  ogpUrl: string | null;
  activeThemeId: string;
  allowBlogAppearanceOverride: boolean;
  /** Which legal pages are published (links in the footer and on the sign-up form). */
  legal: Record<LegalKind, boolean>;
  /** The instance operator's contact form (/contact) is open: a link goes in the footer. */
  contactForm: boolean;
}

export interface LegalDocument {
  kind: LegalKind;
  title: string;
  markdown: string;
  /** Sanitized by the renderer. */
  html: string;
  updatedAt: Date | null;
}

export type LegalSettings = Record<LegalKind, { markdown: string | null; updatedAt: Date | null }>;

/** null or blank text unpublishes the page. */
export type LegalUpdate = Partial<Record<LegalKind, string | null>>;

const LEGAL_FIELDS = {
  terms: { markdown: 'termsMarkdown', updatedAt: 'termsUpdatedAt' },
  privacy: { markdown: 'privacyMarkdown', updatedAt: 'privacyUpdatedAt' },
} as const satisfies Record<
  LegalKind,
  { markdown: keyof SiteSettingsRecord; updatedAt: keyof SiteSettingsRecord }
>;

const legalSettingsOf = (s: SiteSettingsRecord): LegalSettings => ({
  terms: { markdown: s.termsMarkdown, updatedAt: s.termsUpdatedAt },
  privacy: { markdown: s.privacyMarkdown, updatedAt: s.privacyUpdatedAt },
});

export interface SiteUpdate {
  name?: string;
  tagline?: string | null;
  allowBlogAppearanceOverride?: boolean;
}

export interface LatestEntry {
  id: Id;
  slug: string;
  title: string;
  excerpt: string | null;
  publishedAt: Date | null;
  updatedAt: Date | null;
  author: { handle: string; displayName: string; kind: 'user' | 'org' };
}

export interface BlogAppearance {
  title: string;
  accentColor: string | null;
  headerImageUrl: string | null;
  iconUrl: string | null;
  /**
   * The icon for dark mode (prefers-color-scheme: dark or data-theme="dark"). null: iconUrl is
   * used in both modes. Always null while iconUrl is null.
   */
  iconDarkUrl: string | null;
}

export interface BlogAppearanceSettings {
  title: string;
  accentColor: string | null;
  headerImageAssetId: Id | null;
  iconAssetId: Id | null;
  iconDarkAssetId: Id | null;
  overrideAllowed: boolean;
  effective: BlogAppearance;
}

export interface BlogAppearanceUpdate {
  title?: string;
  accentColor?: string | null;
  headerImageAssetId?: Id | null;
  iconAssetId?: Id | null;
  iconDarkAssetId?: Id | null;
}

/** Site identity (name, logo and its dark variant, favicon, OGP), the instance front page and blog appearance. */
export class SiteService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  async getSite(): Promise<PublicSite> {
    return this.#toPublic(await this.#ctx.repo.getSiteSettings());
  }

  async updateSite(principal: Principal, patch: SiteUpdate): Promise<PublicSite> {
    const { repo } = this.#ctx;
    await requireInstanceAdmin(repo, principal);
    const next: Partial<SiteSettingsRecord> = {};
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name) throw new DomainError('validation', 'name must not be empty');
      next.name = name;
    }
    if (patch.tagline !== undefined) next.tagline = patch.tagline?.trim() || null;
    if (patch.allowBlogAppearanceOverride !== undefined) {
      next.allowBlogAppearanceOverride = patch.allowBlogAppearanceOverride;
    }
    const updated = await repo.updateSiteSettings(next);
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'site.update',
      metadata: { ...next },
    });
    return this.#toPublic(updated);
  }

  /** The published page, or null when the admin has not set it. */
  async getLegalDocument(kind: LegalKind): Promise<LegalDocument | null> {
    const fields = LEGAL_FIELDS[kind];
    const site = await this.#ctx.repo.getSiteSettings();
    const markdown = site[fields.markdown];
    if (!markdown) return null;
    const { html } = await this.#ctx.renderer.render(markdown);
    return { kind, title: LEGAL_TITLES[kind], markdown, html, updatedAt: site[fields.updatedAt] };
  }

  async getLegalSettings(principal: Principal): Promise<LegalSettings> {
    const { repo } = this.#ctx;
    await requireInstanceAdmin(repo, principal);
    return legalSettingsOf(await repo.getSiteSettings());
  }

  /** Web session only: these texts are what users agree to when signing up. */
  async updateLegal(principal: Principal, patch: LegalUpdate): Promise<LegalSettings> {
    const { repo, clock } = this.#ctx;
    requireSessionPrincipal(principal, 'editing the terms and privacy policy');
    await requireInstanceAdmin(repo, principal);
    const current = await repo.getSiteSettings();
    const next: Partial<SiteSettingsRecord> = {};
    const changed: LegalKind[] = [];
    for (const kind of LEGAL_KINDS) {
      const value = patch[kind];
      if (value === undefined) continue;
      const markdown = value?.trim() ? value.replaceAll('\r\n', '\n').trimEnd() : null;
      if (markdown && markdown.length > MAX_LEGAL_LENGTH) {
        throw new DomainError(
          'validation',
          `${kind} must be at most ${MAX_LEGAL_LENGTH} characters`,
          {
            field: kind,
          },
        );
      }
      const fields = LEGAL_FIELDS[kind];
      if (markdown === current[fields.markdown]) continue;
      next[fields.markdown] = markdown;
      next[fields.updatedAt] = markdown ? clock.now() : null;
      changed.push(kind);
    }
    if (changed.length === 0) return legalSettingsOf(current);
    const updated = await repo.updateSiteSettings(next);
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'site.update_legal',
      metadata: Object.fromEntries(
        changed.map((kind) => [kind, updated[LEGAL_FIELDS[kind].markdown] ? 'updated' : 'removed']),
      ),
    });
    return legalSettingsOf(updated);
  }

  async uploadImage(
    principal: Principal,
    kind: SiteImageKind,
    input: { mime: string; body: ArrayBuffer },
  ): Promise<PublicSite> {
    const { repo } = this.#ctx;
    await requireInstanceAdmin(repo, principal);
    const blobs = this.#blobs();
    const ext = IMAGE_MIMES[kind][input.mime];
    if (!ext) {
      throw new DomainError('unsupported_media_type', `${input.mime} is not allowed for ${kind}`, {
        allowed: Object.keys(IMAGE_MIMES[kind]),
      });
    }
    if (input.body.byteLength === 0) throw new DomainError('validation', 'file is empty');
    if (input.body.byteLength > MAX_SITE_IMAGE_BYTES) {
      throw new DomainError(
        'payload_too_large',
        `${kind} must be at most ${MAX_SITE_IMAGE_BYTES} bytes`,
      );
    }
    const key = `site/${kind}/${crypto.randomUUID()}.${ext}`;
    await blobs.put(key, input.body, { contentType: input.mime });
    const asset = await repo.insertSiteAsset({
      kind,
      themeId: null,
      path: null,
      r2Key: key,
      mime: input.mime,
      size: input.body.byteLength,
      uploadedByUserId: principal.userId,
    });
    const previous = (await repo.getSiteSettings())[SETTINGS_FIELD[kind]];
    const updated = await repo.updateSiteSettings({ [SETTINGS_FIELD[kind]]: asset.id });
    if (previous) await this.#deleteAssets([previous]);
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'site.upload_image',
      targetType: 'site_asset',
      targetId: asset.id,
      metadata: { kind },
    });
    return this.#toPublic(updated);
  }

  /** Back to the built-in brand file. */
  async clearImage(principal: Principal, kind: SiteImageKind): Promise<PublicSite> {
    const { repo } = this.#ctx;
    await requireInstanceAdmin(repo, principal);
    const previous = (await repo.getSiteSettings())[SETTINGS_FIELD[kind]];
    const updated = await repo.updateSiteSettings({ [SETTINGS_FIELD[kind]]: null });
    if (previous) await this.#deleteAssets([previous]);
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'site.clear_image',
      metadata: { kind },
    });
    return this.#toPublic(updated);
  }

  /** Files under /media/site/. Raw theme CSS is never served (it is inlined after sanitizing). */
  async getMedia(key: string): Promise<{ asset: SiteAssetRecord; object: BlobObject } | null> {
    const { repo, blobs } = this.#ctx;
    if (!blobs || !key.startsWith('site/')) return null;
    const asset = await repo.getSiteAssetByKey(key);
    if (!asset || asset.mime === 'text/css') return null;
    const object = await blobs.get(asset.r2Key);
    return object ? { asset, object } : null;
  }

  /** Newest published posts across the instance. */
  async latestPosts(limit = 30): Promise<LatestEntry[]> {
    const entries = await this.#ctx.repo.listPublishedEntries({ limit: Math.min(limit, 100) });
    return entries.map(({ post, revision, actor }) => ({
      id: post.id,
      slug: post.slug,
      title: revision.title,
      excerpt: revision.excerpt,
      publishedAt: post.publishedAt,
      updatedAt: revision.publishedAt,
      author: { handle: actor.handle, displayName: actor.displayName, kind: actor.kind },
    }));
  }

  /** Public view: overrides apply only while the site allows them. */
  async getBlogAppearance(blogId: Id): Promise<BlogAppearance> {
    const { repo } = this.#ctx;
    const [record, site] = await Promise.all([
      repo.getBlogAppearance(blogId),
      repo.getSiteSettings(),
    ]);
    if (!record) throw notFound('blog');
    if (!site.allowBlogAppearanceOverride) {
      return {
        title: record.title,
        accentColor: null,
        headerImageUrl: null,
        iconUrl: null,
        iconDarkUrl: null,
      };
    }
    const [headerImageUrl, iconUrl, iconDarkUrl] = await Promise.all([
      this.#blogAssetUrl(blogId, record.headerImageAssetId),
      this.#blogAssetUrl(blogId, record.iconAssetId),
      this.#blogAssetUrl(blogId, record.iconDarkAssetId),
    ]);
    return {
      title: record.title,
      accentColor: record.accentColor,
      headerImageUrl,
      iconUrl,
      // Like the site logo: the dark variant only replaces an icon that is there.
      iconDarkUrl: iconUrl ? iconDarkUrl : null,
    };
  }

  async getBlogAppearanceSettings(
    principal: Principal,
    blogId: Id,
  ): Promise<BlogAppearanceSettings> {
    const { repo } = this.#ctx;
    const blog = await loadBlog(repo, blogId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('read_drafts')) throw notFound('blog');
    const [record, site] = await Promise.all([
      repo.getBlogAppearance(blogId),
      repo.getSiteSettings(),
    ]);
    if (!record) throw notFound('blog');
    return {
      title: record.title,
      accentColor: record.accentColor,
      headerImageAssetId: record.headerImageAssetId,
      iconAssetId: record.iconAssetId,
      iconDarkAssetId: record.iconDarkAssetId,
      overrideAllowed: site.allowBlogAppearanceOverride,
      effective: await this.getBlogAppearance(blogId),
    };
  }

  async updateBlogAppearance(
    principal: Principal,
    blogId: Id,
    patch: BlogAppearanceUpdate,
  ): Promise<BlogAppearanceSettings> {
    const { repo } = this.#ctx;
    requireSessionPrincipal(principal, 'changing the blog appearance');
    const blog = await loadBlog(repo, blogId);
    await requireBlogCapability(repo, blog, principal, 'manage');
    const site = await repo.getSiteSettings();
    const touchesOverride =
      patch.accentColor !== undefined ||
      patch.headerImageAssetId !== undefined ||
      patch.iconAssetId !== undefined ||
      patch.iconDarkAssetId !== undefined;
    if (touchesOverride && !site.allowBlogAppearanceOverride) {
      throw new DomainError('forbidden', 'blog appearance overrides are disabled by the admin', {
        reason: 'appearance_override_disabled',
      });
    }
    if (patch.accentColor != null && !isSafeCssColor(patch.accentColor)) {
      throw new DomainError('validation', 'accentColor must be a CSS color');
    }
    for (const assetId of [patch.headerImageAssetId, patch.iconAssetId, patch.iconDarkAssetId]) {
      if (assetId == null) continue;
      const asset = await repo.getAsset(assetId);
      if (!asset || asset.blogId !== blog.id || asset.status !== 'ready') {
        throw new DomainError('validation', 'asset must be a ready image of this blog');
      }
    }
    const title = patch.title?.trim();
    if (patch.title !== undefined && !title)
      throw new DomainError('validation', 'title must not be empty');
    await repo.updateBlogAppearance(blog.id, {
      ...(title && { title }),
      ...(patch.accentColor !== undefined && { accentColor: patch.accentColor?.trim() || null }),
      ...(patch.headerImageAssetId !== undefined && {
        headerImageAssetId: patch.headerImageAssetId,
      }),
      ...(patch.iconAssetId !== undefined && { iconAssetId: patch.iconAssetId }),
      ...(patch.iconDarkAssetId !== undefined && { iconDarkAssetId: patch.iconDarkAssetId }),
    });
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'blog.appearance',
      targetType: 'blog',
      targetId: blog.id,
      metadata: { ...patch },
    });
    return this.getBlogAppearanceSettings(principal, blogId);
  }

  async #blogAssetUrl(blogId: Id, assetId: Id | null): Promise<string | null> {
    if (!assetId) return null;
    const asset = await this.#ctx.repo.getAsset(assetId);
    return asset && asset.blogId === blogId && asset.status === 'ready'
      ? `/media/${asset.r2Key}`
      : null;
  }

  async #toPublic(s: SiteSettingsRecord): Promise<PublicSite> {
    const url = async (id: Id | null) => {
      if (!id) return null;
      const asset = await this.#ctx.repo.getSiteAsset(id);
      return asset ? siteMediaPath(asset) : null;
    };
    const [logoUrl, logoDarkUrl, faviconUrl, ogpUrl] = await Promise.all([
      url(s.logoAssetId),
      url(s.logoDarkAssetId),
      url(s.faviconAssetId),
      url(s.ogpAssetId),
    ]);
    return {
      name: s.name,
      tagline: s.tagline,
      logoUrl,
      logoDarkUrl,
      faviconUrl,
      ogpUrl,
      activeThemeId: s.activeThemeId,
      allowBlogAppearanceOverride: s.allowBlogAppearanceOverride,
      legal: { terms: Boolean(s.termsMarkdown), privacy: Boolean(s.privacyMarkdown) },
      // Only when the form is really published (it also needs a destination that receives).
      contactForm:
        s.contactEnabled && (await new ContactService(this.#ctx).isOpen({ kind: 'instance' })),
    };
  }

  async #deleteAssets(ids: Id[]): Promise<void> {
    const { repo, blobs } = this.#ctx;
    const assets = (await Promise.all(ids.map((id) => repo.getSiteAsset(id)))).filter(
      (a): a is SiteAssetRecord => a !== null,
    );
    await repo.deleteSiteAssets(assets.map((a) => a.id));
    if (blobs) await Promise.all(assets.map((a) => blobs.delete(a.r2Key)));
  }

  #blobs(): BlobStore {
    if (!this.#ctx.blobs) throw new DomainError('invalid_state', 'media storage is not configured');
    return this.#ctx.blobs;
  }
}
