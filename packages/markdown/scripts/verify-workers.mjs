// Bundles the renderer for the browser/worker conditions with esbuild, reports the size,
// and runs it inside workerd through Miniflare (no wrangler, no nodejs_compat).
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const kib = (n) => `${(n / 1024).toFixed(1)} KiB`;

async function bundle(entry) {
  const result = await build({
    entryPoints: [here(entry)],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    target: 'es2022',
    minify: true,
    write: false,
    metafile: true,
    logLevel: 'warning',
  });
  const code = result.outputFiles[0].text;
  const inputs = {};
  const output = Object.values(result.metafile.outputs)[0];
  for (const [file, info] of Object.entries(output?.inputs ?? {})) {
    const pkg =
      /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/.exec(file)?.[1] ??
      'src';
    inputs[pkg] = (inputs[pkg] ?? 0) + info.bytesInOutput;
  }
  return { code, raw: Buffer.byteLength(code), gzip: gzipSync(code).length, inputs };
}

async function run(code) {
  const mf = new Miniflare({
    workers: [
      {
        config: {
          name: 'markdown-check',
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
    const started = performance.now();
    const res = await mf.dispatchFetch('http://localhost/');
    const body = await res.json();
    return { status: res.status, body, wallMs: Math.round(performance.now() - started) };
  } finally {
    await mf.dispose();
  }
}

const checks = {
  core: [
    'class="katex"',
    '<aside class="msg alert">',
    'data-embed-type="card"',
    'youtube-nocookie.com/embed/',
    'task-list-item',
    'class="footnotes"',
  ],
  shiki: [
    '<pre class="code-block shiki has-diff">',
    '--shiki-light:',
    '<span class="line diff add">',
  ],
};

let failed = false;
for (const { name, entry, expected } of [
  { name: 'core (no Shiki)', entry: './worker-entry-core.ts', expected: checks.core },
  { name: 'with Shiki', entry: './worker-entry.ts', expected: [...checks.core, ...checks.shiki] },
]) {
  const b = await bundle(entry);
  const top = Object.entries(b.inputs)
    .sort((a, c) => c[1] - a[1])
    .slice(0, 8)
    .map(([k, v]) => `${k} ${kib(v)}`)
    .join(', ');
  console.log(`\n[${name}] bundle ${kib(b.raw)} (gzip ${kib(b.gzip)})\n  largest: ${top}`);
  const r = await run(b.code);
  const missing = expected.filter((s) => !r.body.html?.includes(s));
  const ok = r.status === 200 && missing.length === 0 && r.body.warnings.length === 0;
  console.log(
    `  workerd: status ${r.status}, first request (incl. module init) ${r.wallMs} ms, warnings ${JSON.stringify(r.body.warnings)}`,
  );
  console.log(
    `  frontmatter: ${JSON.stringify(r.body.frontmatter)}, toc: ${JSON.stringify(r.body.toc)}`,
  );
  if (!ok) {
    failed = true;
    console.error(`  FAILED: missing ${JSON.stringify(missing)}`);
  } else {
    console.log('  OK');
  }
}
process.exitCode = failed ? 1 : 0;
