import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  fmt: {
    ignorePatterns: [
      '**/dist/**',
      '**/migrations/**',
      '**/worker-configuration.d.ts',
      'pnpm-lock.yaml',
      'docs/**',
      // videos/ is an independent project with its own tooling.
      'videos/**',
    ],
    singleQuote: true,
    semi: true,
    printWidth: 100,
  },
  lint: {
    ignorePatterns: ['**/dist/**', '**/migrations/**', '**/worker-configuration.d.ts', 'videos/**'],
    plugins: ['typescript', 'unicorn', 'oxc'],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    overrides: [
      {
        files: ['apps/web/**'],
        plugins: ['react'],
      },
    ],
  },
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'plugins/*/src/**/*.test.ts',
      'apps/*/src/**/*.test.ts',
    ],
    server: {
      deps: {
        // Transform it so the cloudflare:workers alias below applies.
        inline: ['@cloudflare/workers-oauth-provider'],
      },
    },
    alias: {
      // workers-oauth-provider imports it; tests run on Node.
      'cloudflare:workers': fileURLToPath(
        new URL('./packages/server/test-shims/cloudflare-workers.ts', import.meta.url),
      ),
    },
  },
});
