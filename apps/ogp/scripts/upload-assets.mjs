#!/usr/bin/env node
// Uploads the OGP assets (fonts/ and emoji/ built by build-fonts.sh and build-emoji.sh) to the
// OGP_ASSETS bucket of apps/ogp/wrangler.jsonc.
//
//   node apps/ogp/scripts/upload-assets.mjs --local [--persist-to <dir>]   # local dev state
//   node apps/ogp/scripts/upload-assets.mjs --remote                       # the real bucket
//
// --persist-to: where the dev session keeps its state. `pnpm --filter @m-ai-blog/ogp dev` uses
// apps/ogp/.wrangler/state (the default here); with the vite auxiliaryWorkers setup it is
// apps/web/.wrangler/state.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const remote = args.includes('--remote');
if (!remote && !args.includes('--local')) {
  console.error('usage: upload-assets.mjs --local [--persist-to <dir>] | --remote');
  process.exit(2);
}
const persistIndex = args.indexOf('--persist-to');
const persistTo = resolve(
  persistIndex >= 0 ? args[persistIndex + 1] : join(root, '.wrangler', 'state'),
);
const BUCKET = 'm-ai-blog-ogp-assets';

const groups = [
  { dir: 'fonts', match: /\.ttf$/, type: 'font/ttf' },
  { dir: 'fonts', match: /\.txt$/, type: 'text/plain; charset=utf-8' },
  { dir: 'emoji', match: /\.svg$/, type: 'image/svg+xml' },
  { dir: 'emoji', match: /^LICENSE-GRAPHICS$/, type: 'text/plain; charset=utf-8' },
];

const work = mkdtempSync(join(tmpdir(), 'ogp-assets-'));
for (const [index, group] of groups.entries()) {
  const source = join(root, 'assets-dist', group.dir);
  let names;
  try {
    names = readdirSync(source).filter((n) => group.match.test(n));
  } catch {
    console.error(`missing ${source}: run scripts/build-fonts.sh and scripts/build-emoji.sh first`);
    process.exit(1);
  }
  const list = join(work, `${index}.json`);
  writeFileSync(
    list,
    JSON.stringify(names.map((n) => ({ key: `${group.dir}/${n}`, file: join(source, n) }))),
  );
  const target = remote ? ['--remote'] : ['--local', '--persist-to', persistTo];
  console.log(`${group.dir}: ${names.length} files -> ${BUCKET} (${target.join(' ')})`);
  const result = spawnSync(
    'pnpm',
    [
      'exec',
      'wrangler',
      'r2',
      'bulk',
      'put',
      BUCKET,
      '--filename',
      list,
      '--content-type',
      group.type,
      '-c',
      join(root, 'wrangler.jsonc'),
      ...target,
    ],
    { cwd: root, stdio: 'inherit' },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
}
