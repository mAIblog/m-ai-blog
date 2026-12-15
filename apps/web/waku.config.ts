import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'waku/config';

// MAI_OGP=1 runs the OGP image Worker (apps/ogp) in the same dev session, behind the OGP service
// binding (README「OGP 画像」). Without it the binding is not connected and pages fall back to the
// site-wide OGP image.
const withOgp = process.env.MAI_OGP === '1';

export default defineConfig({
  vite: {
    environments: {
      rsc: {
        optimizeDeps: {
          include: [
            'waku > hono/tiny',
            'hono',
            'hono/factory',
            'better-auth/minimal',
            'better-auth/adapters/drizzle',
            'drizzle-orm',
            'drizzle-orm/d1',
            'drizzle-orm/sqlite-core',
          ],
        },
        build: {
          rolldownOptions: {
            platform: 'neutral',
          },
        },
      },
      ssr: {
        optimizeDeps: {
          include: ['waku > rsc-html-stream/server'],
        },
        build: {
          rolldownOptions: {
            platform: 'neutral',
          },
        },
      },
    },
    plugins: [
      cloudflare({
        viteEnvironment: { name: 'rsc', childEnvironments: ['ssr'] },
        inspectorPort: false,
        ...(withOgp && { auxiliaryWorkers: [{ configPath: '../ogp/wrangler.jsonc' }] }),
      }),
    ],
  },
});
