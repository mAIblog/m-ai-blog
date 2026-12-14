import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { resolveRelativePath, sanitizeThemeCss } from './css-sanitize.ts';
import { ThemeError } from './errors.ts';
import { parseManifest } from './manifest.ts';
import { ASSET_TYPES, type ThemeAsset, type ThemeManifest } from './schema.ts';

export interface ThemeAssetFile {
  path: string;
  mime: string;
  bytes: Uint8Array;
}

/** A theme as distributed: theme.json + optional theme.css + assets/. */
export interface ThemePackage {
  manifest: ThemeManifest;
  /** theme.css as authored (unsanitized). */
  sourceCss: string;
  assets: ThemeAssetFile[];
}

export interface ImportedTheme extends ThemePackage {
  /** Sanitized CSS wrapped in @layer theme; asset URLs use the theme-asset: scheme. */
  css: string;
  warnings: string[];
}

export interface ArchiveLimits {
  maxArchiveBytes: number;
  maxTotalBytes: number;
  maxFileBytes: number;
  maxFiles: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxArchiveBytes: 10 * 1024 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
  maxFileBytes: 5 * 1024 * 1024,
  maxFiles: 100,
};

const MAX_CSS_BYTES = 200 * 1024;

export const assetMime = (asset: Pick<ThemeAsset, 'path' | 'type'>): string => {
  const ext = asset.path.split('.').at(-1)!.toLowerCase();
  return (ASSET_TYPES[asset.type] as Record<string, string>)[ext] ?? 'application/octet-stream';
};

const fileName = (name: string) => name.replaceAll('\\', '/');

/** Reads and validates a theme .zip. Files may sit at the root or inside one top-level folder. */
export function readThemeZip(
  archive: Uint8Array,
  limits: Partial<ArchiveLimits> = {},
): ImportedTheme {
  const l = { ...DEFAULT_ARCHIVE_LIMITS, ...limits };
  if (archive.byteLength > l.maxArchiveBytes) {
    throw new ThemeError('archive_too_large', `archive must be at most ${l.maxArchiveBytes} bytes`);
  }
  let declaredTotal = 0;
  let count = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(archive, {
      filter(file) {
        const name = fileName(file.name);
        if (name.endsWith('/') || name.startsWith('__MACOSX/') || /(^|\/)\./.test(name)) {
          return false;
        }
        if (file.compression !== 0 && file.compression !== 8) {
          throw new ThemeError('invalid_archive', `unsupported compression in ${name}`);
        }
        count++;
        declaredTotal += file.originalSize;
        if (count > l.maxFiles) throw new ThemeError('archive_too_large', 'too many files');
        if (file.originalSize > l.maxFileBytes) {
          throw new ThemeError('archive_too_large', `${name} is too large`);
        }
        if (declaredTotal > l.maxTotalBytes) {
          throw new ThemeError('archive_too_large', 'archive expands too large');
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof ThemeError) throw error;
    throw new ThemeError('invalid_archive', 'not a valid zip archive');
  }

  const entries = new Map<string, Uint8Array>();
  let actualTotal = 0;
  for (const [name, bytes] of Object.entries(files)) {
    actualTotal += bytes.byteLength;
    if (bytes.byteLength > l.maxFileBytes || actualTotal > l.maxTotalBytes) {
      throw new ThemeError('archive_too_large', 'archive expands too large');
    }
    entries.set(fileName(name), bytes);
  }

  const prefix = findRootPrefix([...entries.keys()]);
  const get = (path: string) => entries.get(prefix + path);
  const manifestBytes = get('theme.json');
  if (!manifestBytes) throw new ThemeError('invalid_archive', 'theme.json not found');
  let json: unknown;
  try {
    json = JSON.parse(strFromU8(manifestBytes));
  } catch {
    throw new ThemeError('invalid_manifest', 'theme.json is not valid JSON');
  }
  const manifest = parseManifest(json);

  const assets: ThemeAssetFile[] = manifest.assets.map((asset) => {
    const bytes = get(asset.path);
    if (!bytes) {
      throw new ThemeError('missing_asset', `${asset.path} is declared but not in the archive`);
    }
    return { path: asset.path, mime: assetMime(asset), bytes };
  });

  const cssBytes = get('theme.css');
  if (cssBytes && cssBytes.byteLength > MAX_CSS_BYTES) {
    throw new ThemeError('css_too_large', 'theme.css is too large');
  }
  const sourceCss = cssBytes ? strFromU8(cssBytes) : '';
  const { css, warnings } = compileSourceCss(manifest, sourceCss, assets);

  const known = new Set(['theme.json', 'theme.css', ...manifest.assets.map((a) => a.path)]);
  for (const name of entries.keys()) {
    const path = name.slice(prefix.length);
    if (!known.has(path)) warnings.push(`ignored undeclared file ${path.slice(0, 120)}`);
  }
  return { manifest, sourceCss, assets, css, warnings };
}

/** Sanitizes theme.css against the declared assets (CSS assets are inlined on @import). */
export function compileSourceCss(
  manifest: ThemeManifest,
  sourceCss: string,
  assets: ThemeAssetFile[],
): { css: string; warnings: string[] } {
  if (!sourceCss.trim()) return { css: '', warnings: [] };
  const declared = new Map(manifest.assets.map((a) => [a.path, a]));
  const files = new Map(assets.map((a) => [a.path, a]));
  return sanitizeThemeCss(sourceCss, {
    resolveAsset(ref, fromPath) {
      const path = resolveRelativePath(ref, fromPath);
      return path && declared.has(path) ? path : null;
    },
    loadCss(path) {
      const file = files.get(path);
      return declared.get(path)?.type === 'css' && file ? strFromU8(file.bytes) : null;
    },
  });
}

function findRootPrefix(names: string[]): string {
  if (names.includes('theme.json')) return '';
  const candidates = names.filter((n) => /^[^/]+\/theme\.json$/.test(n));
  if (candidates.length !== 1) return '';
  const prefix = candidates[0]!.slice(0, -'theme.json'.length);
  return names.every((n) => n.startsWith(prefix)) ? prefix : '';
}

/** Builds a distributable .zip (theme.json, theme.css, assets/). */
export function writeThemeZip(pkg: ThemePackage): Uint8Array<ArrayBuffer> {
  const { id, ...rest } = pkg.manifest;
  const files: Zippable = {
    'theme.json': strToU8(JSON.stringify({ id, ...rest }, null, 2) + '\n'),
  };
  if (pkg.sourceCss.trim()) files['theme.css'] = strToU8(pkg.sourceCss);
  for (const asset of pkg.assets) {
    files[asset.path] = [asset.bytes, { level: asset.mime.startsWith('font/woff') ? 0 : 6 }];
  }
  return zipSync(files, { level: 6, mtime: new Date('2026-01-01T00:00:00Z') });
}
