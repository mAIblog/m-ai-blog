import { rebaseAssetUrls } from './css-sanitize.ts';
import type { ThemeManifest } from './schema.ts';
import { fontFaceCss, resolveTokens, tokensToCss } from './tokens.ts';

export interface CompileThemeOptions {
  /** Sanitized theme CSS (output of readThemeZip / compileSourceCss). */
  css?: string;
  /** Public URL of a declared asset. */
  assetUrl?: (path: string) => string;
}

/** Everything a page needs in <head>: tokens, @font-face and the layered theme CSS. */
export function compileThemeCss(
  manifest: ThemeManifest,
  options: CompileThemeOptions = {},
): string {
  const assetUrl = options.assetUrl ?? ((path: string) => path);
  return [
    '@layer mb-base, theme;',
    tokensToCss(resolveTokens(manifest)),
    fontFaceCss(manifest, assetUrl),
    options.css ? rebaseAssetUrls(options.css, assetUrl) : '',
  ]
    .filter(Boolean)
    .join('\n');
}
