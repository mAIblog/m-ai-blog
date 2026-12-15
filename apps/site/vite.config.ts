import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite-plus';
import { DEFAULT_MEDIA_BASE, PAGE_FILES, renderPage } from './src/site.ts';

/**
 * Fills the shared head, header and footer into every page, and the video base URL
 * (VITE_MEDIA_BASE, e.g. from .env.local or the shell; default https://media.maiblog.dev).
 * The footer shows the product version from the root package.json.
 */
function sitePages(): Plugin {
  let mediaBase = DEFAULT_MEDIA_BASE;
  const { version } = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  ) as { version: string };
  return {
    name: 'maiblog-site-pages',
    configResolved(config) {
      const value = config.env.VITE_MEDIA_BASE;
      if (typeof value === 'string' && value.trim()) mediaBase = value.trim().replace(/\/+$/, '');
    },
    transformIndexHtml: {
      // Before Vite's own processing, so the injected stylesheet is bundled.
      order: 'pre',
      handler: (html, ctx) => renderPage(html, ctx.path, { mediaBase, version }),
    },
  };
}

export default defineConfig({
  appType: 'mpa',
  plugins: [sitePages()],
  build: {
    rollupOptions: {
      input: Object.fromEntries(PAGE_FILES.map((file) => [file.replace(/\.html$/, ''), file])),
    },
  },
});
