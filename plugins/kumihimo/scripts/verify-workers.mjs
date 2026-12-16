// Bundles the kumihimo fence renderer for workerd and renders a diagram inside it through
// Miniflare (no wrangler, no nodejs_compat): checks that elkjs runs on Workers.
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const result = await build({
  entryPoints: [fileURLToPath(new URL('./worker-entry.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  conditions: ['workerd', 'worker', 'browser'],
  target: 'es2022',
  minify: true,
  write: false,
  logLevel: 'warning',
});
const code = result.outputFiles[0].text;
const mf = new Miniflare({
  workers: [
    {
      config: {
        name: 'kumihimo-check',
        compatibilityDate: '2026-12-01',
        manifest: {
          mainModule: 'worker.js',
          modules: { 'worker.js': { type: 'esm', contents: code } },
        },
      },
    },
  ],
});
try {
  const res = await mf.dispatchFetch('http://localhost/');
  const body = await res.json();
  console.log(
    JSON.stringify({
      status: res.status,
      bundle: { raw: code.length, gzip: gzipSync(code).length },
      body,
    }),
  );
  if (res.status !== 200 || body.svgs !== 2) process.exitCode = 1;
} finally {
  await mf.dispose();
}
