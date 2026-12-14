import {
  BUILTIN_THEMES,
  compileThemeCss,
  DEFAULT_THEME_ID,
  defaultTheme,
  getBuiltinTheme,
  isBuiltinThemeId,
  parseManifest,
  readThemeZip,
  ThemeError,
  writeThemeZip,
  type ThemeAssetFile,
  type ThemeManifest,
} from '@m-ai-blog/theme';
import { DomainError, notFound } from '../errors.ts';
import type { Principal } from '../principal.ts';
import type { BlobStore } from '../ports.ts';
import { audit } from '../services/audit.ts';
import type { ServiceContext } from '../services/context.ts';
import { requireInstanceAdmin } from '../services/permissions.ts';
import { randomHex } from '../util.ts';
import type { ThemeRecord } from './repository.ts';
import { siteMediaPath } from './site-service.ts';

export interface ThemeSummary {
  id: string;
  name: string;
  version: string;
  author: string | null;
  license: string | null;
  description: string | null;
  scheme: ThemeManifest['scheme'];
  layout: ThemeManifest['layout'];
  builtin: boolean;
  active: boolean;
}

export interface CompiledTheme {
  id: string;
  manifest: ThemeManifest;
  /** Tokens, @font-face and sanitized theme CSS; safe to inline in <style>. */
  css: string;
}

export interface ThemeImportResult {
  theme: ThemeSummary;
  warnings: string[];
  replaced: boolean;
}

const summary = (manifest: ThemeManifest, builtin: boolean, activeId: string): ThemeSummary => ({
  id: manifest.id,
  name: manifest.name,
  version: manifest.version,
  author: manifest.author ?? null,
  license: manifest.license ?? null,
  description: manifest.description ?? null,
  scheme: manifest.scheme,
  layout: manifest.layout,
  builtin,
  active: manifest.id === activeId,
});

const manifestOf = (record: ThemeRecord): ThemeManifest => parseManifest(record.manifestJson);

/** Theme catalog: built-in themes plus imported .zip themes stored in D1 / R2 (design §6.1). */
export class ThemeService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  async list(principal: Principal): Promise<ThemeSummary[]> {
    const { repo } = this.#ctx;
    await requireInstanceAdmin(repo, principal);
    const [settings, records] = await Promise.all([repo.getSiteSettings(), repo.listThemes()]);
    return [
      ...BUILTIN_THEMES.map((m) => summary(m, true, settings.activeThemeId)),
      ...records.map((r) => summary(manifestOf(r), false, settings.activeThemeId)),
    ];
  }

  async importZip(
    principal: Principal,
    archive: Uint8Array,
    options: { replace?: boolean } = {},
  ): Promise<ThemeImportResult> {
    const { repo } = this.#ctx;
    await requireInstanceAdmin(repo, principal);
    const blobs = this.#blobs();
    let imported;
    try {
      imported = readThemeZip(archive);
    } catch (error) {
      if (error instanceof ThemeError) {
        const code = error.code === 'archive_too_large' ? 'payload_too_large' : 'validation';
        throw new DomainError(code, error.message, { reason: error.code, ...error.details });
      }
      throw error;
    }
    const { manifest } = imported;
    if (isBuiltinThemeId(manifest.id)) {
      throw new DomainError('conflict', `"${manifest.id}" is a built-in theme id`, {
        reason: 'theme_id_reserved',
      });
    }
    const existing = await repo.getTheme(manifest.id);
    if (existing && !options.replace) {
      throw new DomainError('conflict', `theme "${manifest.id}" already exists`, {
        reason: 'theme_exists',
      });
    }

    const assetPrefix = `site/themes/${manifest.id}/${randomHex(6)}/`;
    for (const asset of imported.assets) {
      await blobs.put(assetPrefix + asset.path, asset.bytes, { contentType: asset.mime });
    }
    const previousAssets = existing ? await repo.listThemeAssets(manifest.id) : [];
    await repo.saveTheme({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      manifestJson: manifest,
      sourceCss: imported.sourceCss,
      css: imported.css,
      assetPrefix,
      importedByUserId: principal.userId,
    });
    if (previousAssets.length > 0) {
      await repo.deleteSiteAssets(previousAssets.map((a) => a.id));
      await Promise.all(previousAssets.map((a) => blobs.delete(a.r2Key)));
    }
    for (const asset of imported.assets) {
      await repo.insertSiteAsset({
        kind: 'theme',
        themeId: manifest.id,
        path: asset.path,
        r2Key: assetPrefix + asset.path,
        mime: asset.mime,
        size: asset.bytes.byteLength,
        uploadedByUserId: principal.userId,
      });
    }
    await audit(this.#ctx, principal, {
      blogId: null,
      action: existing ? 'theme.replace' : 'theme.import',
      targetType: 'theme',
      targetId: manifest.id,
      metadata: { version: manifest.version, warnings: imported.warnings.length },
    });
    const settings = await repo.getSiteSettings();
    return {
      theme: summary(manifest, false, settings.activeThemeId),
      warnings: imported.warnings,
      replaced: Boolean(existing),
    };
  }

  async exportZip(
    principal: Principal,
    id: string,
  ): Promise<{ filename: string; bytes: Uint8Array<ArrayBuffer> }> {
    const { repo } = this.#ctx;
    await requireInstanceAdmin(repo, principal);
    const builtin = getBuiltinTheme(id);
    if (builtin) {
      return {
        filename: `${id}-${builtin.version}.zip`,
        bytes: writeThemeZip({ manifest: builtin, sourceCss: '', assets: [] }),
      };
    }
    const record = await repo.getTheme(id);
    if (!record) throw notFound('theme');
    const manifest = manifestOf(record);
    const blobs = this.#blobs();
    const stored = new Map((await repo.listThemeAssets(id)).map((a) => [a.path, a]));
    const assets: ThemeAssetFile[] = [];
    for (const declared of manifest.assets) {
      const asset = stored.get(declared.path);
      const object = asset ? await blobs.get(asset.r2Key) : null;
      if (!asset || !object)
        throw new DomainError('invalid_state', `asset ${declared.path} is missing`);
      assets.push({
        path: declared.path,
        mime: asset.mime,
        bytes: new Uint8Array(await new Response(object.body).arrayBuffer()),
      });
    }
    return {
      filename: `${id}-${manifest.version}.zip`,
      bytes: writeThemeZip({ manifest, sourceCss: record.sourceCss, assets }),
    };
  }

  async activate(principal: Principal, id: string): Promise<ThemeSummary> {
    const { repo } = this.#ctx;
    await requireInstanceAdmin(repo, principal);
    const manifest = getBuiltinTheme(id) ?? (await this.#importedManifest(id));
    await repo.updateSiteSettings({ activeThemeId: id });
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'theme.activate',
      targetType: 'theme',
      targetId: id,
    });
    return summary(manifest, isBuiltinThemeId(id), id);
  }

  async remove(principal: Principal, id: string): Promise<void> {
    const { repo } = this.#ctx;
    await requireInstanceAdmin(repo, principal);
    if (isBuiltinThemeId(id))
      throw new DomainError('invalid_state', 'built-in themes cannot be deleted');
    const settings = await repo.getSiteSettings();
    if (settings.activeThemeId === id) {
      throw new DomainError('invalid_state', 'the active theme cannot be deleted', {
        reason: 'theme_active',
      });
    }
    if (!(await repo.getTheme(id))) throw notFound('theme');
    const assets = await repo.listThemeAssets(id);
    await repo.deleteTheme(id);
    if (this.#ctx.blobs) await Promise.all(assets.map((a) => this.#ctx.blobs!.delete(a.r2Key)));
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'theme.delete',
      targetType: 'theme',
      targetId: id,
    });
  }

  /** Admin-only: the compiled CSS of any theme, for previewing before it is applied. */
  async preview(principal: Principal, id: string): Promise<CompiledTheme> {
    await requireInstanceAdmin(this.#ctx.repo, principal);
    const compiled = await this.#compile(id);
    if (!compiled) throw notFound('theme');
    return compiled;
  }

  /** The active theme; falls back to the default theme if the stored id no longer exists. */
  async active(): Promise<CompiledTheme> {
    const settings = await this.#ctx.repo.getSiteSettings();
    return (
      (await this.#compile(settings.activeThemeId)) ?? (await this.#compile(DEFAULT_THEME_ID))!
    );
  }

  async #compile(id: string): Promise<CompiledTheme | null> {
    const builtin = getBuiltinTheme(id);
    if (builtin) return { id, manifest: builtin, css: compileThemeCss(builtin) };
    const record = await this.#ctx.repo.getTheme(id);
    if (!record) return null;
    let manifest: ThemeManifest;
    try {
      manifest = manifestOf(record);
    } catch {
      return { id: DEFAULT_THEME_ID, manifest: defaultTheme, css: compileThemeCss(defaultTheme) };
    }
    const css = compileThemeCss(manifest, {
      css: record.css,
      assetUrl: (path) => siteMediaPath({ r2Key: record.assetPrefix + path }),
    });
    return { id, manifest, css };
  }

  async #importedManifest(id: string): Promise<ThemeManifest> {
    const record = await this.#ctx.repo.getTheme(id);
    if (!record) throw notFound('theme');
    return manifestOf(record);
  }

  #blobs(): BlobStore {
    if (!this.#ctx.blobs) throw new DomainError('invalid_state', 'media storage is not configured');
    return this.#ctx.blobs;
  }
}
