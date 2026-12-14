import { DEFAULT_DARK, DEFAULT_LIGHT, DEFAULT_TOKENS } from './builtin.ts';
import { COLOR_TOKENS, type ColorPalette, type ThemeManifest } from './schema.ts';

export interface ResolvedTokens {
  scheme: ThemeManifest['scheme'];
  light: ColorPalette;
  dark: ColorPalette;
  font: { body: string; heading: string; mono: string };
  radius: { sm: string; md: string; lg: string };
  spacing: { unit: string };
  contentWidth: string;
}

/** Missing tokens fall back to the default theme. */
export function resolveTokens(manifest: ThemeManifest): ResolvedTokens {
  const t = manifest.tokens;
  let light: ColorPalette = { ...DEFAULT_LIGHT, ...stripUndefined(t.color.light) };
  let dark: ColorPalette = { ...DEFAULT_DARK, ...stripUndefined(t.color.dark) };
  if (manifest.scheme === 'dark-only') light = dark;
  if (manifest.scheme === 'light-only') dark = light;
  return {
    scheme: manifest.scheme,
    light,
    dark,
    font: { ...DEFAULT_TOKENS.font, ...stripUndefined(t.font) },
    radius: { ...DEFAULT_TOKENS.radius, ...stripUndefined(t.radius) },
    spacing: { ...DEFAULT_TOKENS.spacing, ...stripUndefined(t.spacing) },
    contentWidth: t.contentWidth ?? DEFAULT_TOKENS.contentWidth,
  };
}

function stripUndefined<T extends object>(
  value: T,
): { [K in keyof T]-?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]-?: Exclude<T[K], undefined>;
  };
}

const kebab = (key: string): string => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export const colorVar = (token: string): string => `--mb-color-${kebab(token)}`;

const colorDecls = (palette: ColorPalette): string =>
  COLOR_TOKENS.map((k) => `${colorVar(k)}:${palette[k]};`).join('');

/** CSS custom properties (--mb-*) for :root, with light/dark via prefers-color-scheme and data-theme. */
export function tokensToCss(tokens: ResolvedTokens): string {
  const base = [
    `--mb-font-body:${tokens.font.body};`,
    `--mb-font-heading:${tokens.font.heading};`,
    `--mb-font-mono:${tokens.font.mono};`,
    `--mb-radius-sm:${tokens.radius.sm};`,
    `--mb-radius-md:${tokens.radius.md};`,
    `--mb-radius-lg:${tokens.radius.lg};`,
    `--mb-space:${tokens.spacing.unit};`,
    `--mb-content-width:${tokens.contentWidth};`,
  ].join('');
  if (tokens.scheme !== 'auto') {
    const scheme = tokens.scheme === 'dark-only' ? 'dark' : 'light';
    return `:root{color-scheme:${scheme};${base}${colorDecls(tokens.light)}}`;
  }
  const dark = `color-scheme:dark;${colorDecls(tokens.dark)}`;
  return [
    `:root{color-scheme:light;${base}${colorDecls(tokens.light)}}`,
    `@media (prefers-color-scheme: dark){:root:not([data-theme='light']){${dark}}}`,
    `:root[data-theme='dark']{${dark}}`,
  ].join('\n');
}

const cssString = (value: string): string => `"${value.replace(/["\\\n<]/g, '')}"`;

/** @font-face rules for the theme's declared font assets. */
export function fontFaceCss(manifest: ThemeManifest, assetUrl: (path: string) => string): string {
  return manifest.assets
    .flatMap((asset) => {
      if (asset.type !== 'font' || !asset.font) return [];
      const ext = asset.path.split('.').at(-1)!.toLowerCase();
      const format = ext === 'ttf' ? 'truetype' : ext === 'otf' ? 'opentype' : ext;
      return [
        `@font-face{font-family:${cssString(asset.font.family)};src:url(${cssString(assetUrl(asset.path))}) format("${format}");font-weight:${asset.font.weight};font-style:${asset.font.style};font-display:swap}`,
      ];
    })
    .join('\n');
}
