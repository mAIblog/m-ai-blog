import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vite-plus/test';
import { BUILTIN_THEMES, defaultTheme, getBuiltinTheme, nightTheme } from './builtin.ts';
import { compileThemeCss } from './compile.ts';
import { ThemeError } from './errors.ts';
import { parseManifest } from './manifest.ts';
import { readThemeZip, writeThemeZip } from './package.ts';
import { isSafeCssColor } from './schema.ts';
import { resolveTokens, tokensToCss } from './tokens.ts';

const manifestJson = {
  id: 'paper',
  name: 'Paper',
  version: '1.2.0',
  author: 'someone',
  license: 'MIT',
  tokens: { color: { light: { accent: '#884422' }, dark: { accent: 'oklch(70% 0.1 50)' } } },
  layout: { list: 'cards' },
  assets: [
    {
      path: 'assets/fonts/serif.woff2',
      type: 'font',
      font: { family: 'Paper Serif', weight: '400' },
    },
    { path: 'assets/bg.png', type: 'image' },
  ],
};

const zipOf = (files: Record<string, string | Uint8Array>) =>
  zipSync(
    Object.fromEntries(
      Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v]),
    ),
  );

const validZip = () =>
  zipOf({
    'theme.json': JSON.stringify(manifestJson),
    'theme.css':
      '.site-header { background: url(assets/bg.png) } .x { background: url(https://evil/x) }',
    'assets/fonts/serif.woff2': new Uint8Array([1, 2, 3]),
    'assets/bg.png': new Uint8Array([4, 5]),
    'README.txt': 'hello',
  });

describe('manifest', () => {
  it('fills defaults and derives the id from the name', () => {
    const m = parseManifest({ name: 'My Theme!' });
    expect(m.id).toBe('my-theme');
    expect(m.scheme).toBe('auto');
    expect(m.layout).toEqual({ list: 'list', header: 'simple' });
    expect(m.assets).toEqual([]);
  });

  it('requires an explicit id when the name has no latin characters', () => {
    expect(() => parseManifest({ name: 'テーマ' })).toThrow(ThemeError);
    expect(parseManifest({ name: 'テーマ', id: 'jp' }).id).toBe('jp');
  });

  it('rejects unsafe token values', () => {
    for (const bad of ['red;}body{x', 'url(x)', 'expression(1)', 'rgb(1,2,3);x', 'var(--x)']) {
      expect(() => parseManifest({ name: 'x', tokens: { color: { light: { bg: bad } } } })).toThrow(
        ThemeError,
      );
    }
    expect(() =>
      parseManifest({ name: 'x', tokens: { font: { body: 'a"; } body { x' } } }),
    ).toThrow(ThemeError);
    expect(() => parseManifest({ name: 'x', tokens: { contentWidth: '10px;x' } })).toThrow(
      ThemeError,
    );
  });

  it('validates asset paths and types', () => {
    for (const path of [
      '../x.png',
      'assets/../x.png',
      '/assets/x.png',
      'x.png',
      'assets/a b.png',
    ]) {
      expect(() => parseManifest({ name: 'x', assets: [{ path, type: 'image' }] })).toThrow(
        ThemeError,
      );
    }
    expect(() =>
      parseManifest({ name: 'x', assets: [{ path: 'assets/x.svg', type: 'image' }] }),
    ).toThrow(ThemeError);
    expect(() =>
      parseManifest({ name: 'x', assets: [{ path: 'assets/x.woff2', type: 'font' }] }),
    ).toThrow(/font.family/);
  });

  it('accepts colors in common formats', () => {
    for (const c of [
      '#fff',
      '#2b2d31',
      '#2b2d31cc',
      'rgb(1 2 3 / 50%)',
      'oklch(70% 0.1 50)',
      'gray',
    ]) {
      expect(isSafeCssColor(c)).toBe(true);
    }
  });
});

describe('tokens', () => {
  it('emits --mb-* variables with light/dark variants', () => {
    const css = tokensToCss(resolveTokens(defaultTheme));
    expect(css).toContain('--mb-color-bg:#efeeeb;');
    expect(css).toContain('--mb-color-text:#2b2d31;');
    expect(css).toContain('--mb-color-text-muted:');
    expect(css).toContain('--mb-font-heading:"Barlow Condensed"');
    expect(css).toContain("@media (prefers-color-scheme: dark){:root:not([data-theme='light'])");
    expect(css).toContain(":root[data-theme='dark']{color-scheme:dark;");
  });

  it('dark-only themes ignore the light palette', () => {
    const css = tokensToCss(resolveTokens(nightTheme));
    expect(css).not.toContain('prefers-color-scheme');
    expect(css).toContain('color-scheme:dark');
  });

  it('falls back to default tokens for missing values', () => {
    const t = resolveTokens(parseManifest(manifestJson));
    expect(t.light.accent).toBe('#884422');
    expect(t.light.bg).toBe('#efeeeb');
    expect(t.contentWidth).toBe('46rem');
  });
});

describe('builtin themes', () => {
  it('has default and a dark theme', () => {
    expect(BUILTIN_THEMES.map((t) => t.id)).toEqual(['default', 'night']);
    expect(getBuiltinTheme('night')?.scheme).toBe('dark-only');
    expect(getBuiltinTheme('nope')).toBeNull();
  });
});

describe('zip import/export', () => {
  it('reads a valid archive, sanitizes css and reports warnings', () => {
    const theme = readThemeZip(validZip());
    expect(theme.manifest.id).toBe('paper');
    expect(theme.assets.map((a) => [a.path, a.mime])).toEqual([
      ['assets/fonts/serif.woff2', 'font/woff2'],
      ['assets/bg.png', 'image/png'],
    ]);
    expect(theme.css).toContain('url("theme-asset:assets/bg.png")');
    expect(theme.css).not.toContain('evil');
    expect(theme.warnings.some((w) => w.includes('README.txt'))).toBe(true);
    expect(theme.sourceCss).toContain('evil');
  });

  it('accepts archives with a single top-level folder', () => {
    const zip = zipOf({ 'paper/theme.json': JSON.stringify({ name: 'Paper' }) });
    expect(readThemeZip(zip).manifest.id).toBe('paper');
  });

  it('round-trips through export', () => {
    const theme = readThemeZip(validZip());
    const again = readThemeZip(writeThemeZip(theme));
    expect(again.manifest).toEqual(theme.manifest);
    expect(again.sourceCss).toBe(theme.sourceCss);
    expect(again.assets.map((a) => [...a.bytes])).toEqual(theme.assets.map((a) => [...a.bytes]));
  });

  it('rejects broken or incomplete archives', () => {
    expect(() => readThemeZip(new Uint8Array([1, 2, 3]))).toThrow(ThemeError);
    expect(() => readThemeZip(zipOf({ 'x.txt': 'x' }))).toThrow(/theme.json not found/);
    expect(() => readThemeZip(zipOf({ 'theme.json': '{' }))).toThrow(/not valid JSON/);
    expect(() =>
      readThemeZip(
        zipOf({ 'theme.json': JSON.stringify({ ...manifestJson, assets: manifestJson.assets }) }),
      ),
    ).toThrow(/declared but not in the archive/);
  });

  it('enforces size limits before inflating', () => {
    const big = zipOf({
      'theme.json': JSON.stringify({ name: 'x' }),
      'assets/a.png': new Uint8Array(2048),
    });
    expect(() => readThemeZip(big, { maxFileBytes: 1024 })).toThrow(/too large/);
    expect(() => readThemeZip(big, { maxFiles: 1 })).toThrow(/too many files/);
    expect(() => readThemeZip(big, { maxArchiveBytes: 10 })).toThrow(/at most/);
  });

  it('ignores path traversal entries', () => {
    const zip = zipOf({ 'theme.json': JSON.stringify({ name: 'x' }), '../evil.css': 'x' });
    const theme = readThemeZip(zip);
    expect(theme.assets).toEqual([]);
  });
});

describe('compileThemeCss', () => {
  it('combines layer order, tokens, font faces and theme css with real asset urls', () => {
    const theme = readThemeZip(validZip());
    const css = compileThemeCss(theme.manifest, {
      css: theme.css,
      assetUrl: (p) => `/media/site/themes/paper/v1/${p}`,
    });
    expect(css.startsWith('@layer mb-base, theme;')).toBe(true);
    expect(css).toContain(
      '@font-face{font-family:"Paper Serif";src:url("/media/site/themes/paper/v1/assets/fonts/serif.woff2") format("woff2");font-weight:400',
    );
    expect(css).toContain('url("/media/site/themes/paper/v1/assets/bg.png")');
    expect(css).not.toContain('theme-asset:');
  });
});
