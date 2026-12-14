// Records the browser scenes for the videos against a local wrangler dev (port 3000).
//
//   node record/record.ts                 build apps/web, start a fresh demo instance, seed, record all ready scenes
//   node record/record.ts --scenes=editor,theme   only these scenes
//   node record/record.ts --origin=http://localhost:3000 --keep-state   reuse a running server and its data
//   node record/record.ts --seed-only     start + seed, then keep the server running until Ctrl+C
//   node record/record.ts --list          list scenes
//
// Options: --skip-build (reuse apps/web/dist), --speed=2 (shorter pauses, for trying scenes), --headed.
// The cross-server scenes start a second instance on port 3001 (own state in .state/wrangler-peer)
// when they first need it; --peer-origin=http://localhost:3001 reuses a running one.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { ApiClient } from './lib/api.ts';
import { CURSOR_SCRIPT, Human } from './lib/human.ts';
import { startServer, waitForHealth } from './lib/server.ts';
import { demoThemeZip } from './lib/theme-zip.ts';
import { PEER_PORT, seedPeer, type PeerSeed } from './peer.ts';
import { SCENES, type Scene } from './scenes.ts';
import { login, seed, type SeedResult } from './seed.ts';

const videosDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(videosDir, '..');
const stateDir = join(videosDir, '.state');
const persistDir = join(stateDir, 'wrangler');
const seedFile = join(stateDir, 'seed.json');
const peerPersistDir = join(stateDir, 'wrangler-peer');
const peerSeedFile = join(stateDir, 'peer-seed.json');
// Both instances may fetch each other over http on localhost (see docs/federation-dev.md).
const FEDERATION_VARS = { FEDERATION_ALLOW_PRIVATE_ADDRESS: 'true' };
const PORT = 3000;
const SIZE = { width: 1920, height: 1080 };

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k!, v ?? 'true'] as const;
  }),
);
const log = (line: string) => console.log(line);

if (args.has('list')) {
  for (const s of SCENES)
    console.log(`${s.video}/${s.name}${s.status === 'todo' ? '  (todo)' : ''}`);
  process.exit(0);
}

const wanted = args.get('scenes')?.split(',').filter(Boolean);
const selected = SCENES.filter((s) =>
  wanted
    ? wanted.includes(s.name) || wanted.includes(`${s.video}/${s.name}`)
    : s.status === 'ready',
);
const speed = Number(args.get('speed') ?? '1') || 1;

let peer: Promise<PeerSeed> | null = null;
let stopPeer = () => {};
let snapshotConfig: string | undefined;

/** Starts and seeds the peer instance the first time a scene asks for it. */
function getPeer(mainOrigin: string, seedResult: SeedResult): Promise<PeerSeed> {
  peer ??= (async () => {
    let origin = args.get('peer-origin');
    if (origin) {
      await waitForHealth(origin, 10_000);
    } else {
      log('starting the peer instance…');
      const server = await startServer({
        appDir: join(repoRoot, 'apps', 'web'),
        stateDir,
        persistDir: peerPersistDir,
        port: PEER_PORT,
        inspectorPort: 9241,
        build: false,
        snapshot: snapshotConfig,
        vars: FEDERATION_VARS,
        log: (line) => {
          if (args.has('verbose') || !line.startsWith('[wrangler]')) log(`  [peer] ${line}`);
        },
      });
      origin = server.origin;
      stopPeer = server.stop;
    }
    if (existsSync(peerSeedFile) && args.has('keep-state')) {
      return JSON.parse(readFileSync(peerSeedFile, 'utf8')) as PeerSeed;
    }
    const seeded = await seedPeer(origin, mainOrigin, seedResult.blogs.sora, (s) => log(`  ${s}`));
    writeFileSync(peerSeedFile, JSON.stringify(seeded, null, 2));
    return seeded;
  })();
  return peer;
}

async function recordScene(
  browser: Browser,
  scene: Scene,
  origin: string,
  seedResult: SeedResult | null,
) {
  const outDir = join(videosDir, 'recordings', scene.video);
  const tmpDir = join(stateDir, 'video-tmp');
  mkdirSync(outDir, { recursive: true });
  rmSync(tmpDir, { recursive: true, force: true });

  const context = await browser.newContext({
    viewport: SIZE,
    screen: SIZE,
    deviceScaleFactor: 1,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    colorScheme: 'light',
    recordVideo: { dir: tmpDir, size: SIZE },
  });
  await context.addInitScript(CURSOR_SCRIPT);
  if (scene.user) {
    const api = await login(origin, scene.user);
    await context.addCookies(api.playwrightCookies());
  }
  const page = await context.newPage();
  const started = Date.now();
  const marks: Record<string, number> = {};
  const boxes: Record<string, { x: number; y: number; w: number; h: number }> = {};
  const human = new Human(page, speed);
  await page.mouse.move(960, 600);

  let error: unknown = null;
  try {
    await scene.run({
      page,
      human,
      origin,
      seed: seedResult as SeedResult,
      stateDir,
      repoRoot,
      mark: (label) => {
        marks[label] = Math.round((Date.now() - started) / 100) / 10;
      },
      box: async (name, ...locators) => {
        // Bring the element into view first (smoothly), so the box matches what the video shows.
        const first = await locators[0]?.boundingBox().catch(() => null);
        if (first && (first.y < 0 || first.y + Math.min(first.height, 900) > SIZE.height)) {
          await locators[0]!
            .evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }))
            .catch(() => undefined);
          await page.waitForTimeout(800);
        }
        const found = (
          await Promise.all(locators.map((l) => l.boundingBox().catch(() => null)))
        ).filter((b): b is NonNullable<typeof b> => b !== null);
        if (found.length === 0) return;
        const x = Math.min(...found.map((b) => b.x));
        const y = Math.min(...found.map((b) => b.y));
        const right = Math.max(...found.map((b) => b.x + b.width));
        const bottom = Math.max(...found.map((b) => b.y + b.height));
        boxes[name] = {
          x: Math.round(x),
          y: Math.round(y),
          w: Math.round(right - x),
          h: Math.round(bottom - y),
        };
      },
      as: (key) => login(origin, key),
      peer: () => getPeer(origin, seedResult as SeedResult),
      switchTo: async (api) => {
        await context.clearCookies();
        await context.addCookies(api.playwrightCookies());
      },
      log: (line) => log(`    ${line}`),
    });
  } catch (e) {
    error = e;
    await page.screenshot({ path: join(outDir, `${scene.name}.error.png`) }).catch(() => undefined);
  }
  const video = page.video();
  await context.close();
  const target = join(outDir, `${scene.name}.webm`);
  if (error) {
    await video?.delete().catch(() => undefined);
    throw error;
  }
  if (!video) throw new Error('no video was recorded');
  renameSync(await video.path(), target);
  writeFileSync(join(outDir, `${scene.name}.marks.json`), JSON.stringify(marks, null, 2) + '\n');
  writeFileSync(join(outDir, `${scene.name}.boxes.json`), JSON.stringify(boxes, null, 2) + '\n');
  rmSync(join(outDir, `${scene.name}.error.png`), { force: true });
  return { target, marks, seconds: (Date.now() - started) / 1000 };
}

async function main() {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'yozakura-theme.zip'), demoThemeZip());

  let origin = args.get('origin');
  let stop = () => {};
  if (origin) {
    await waitForHealth(origin, 10_000);
  } else {
    if (!args.has('keep-state')) {
      rmSync(persistDir, { recursive: true, force: true });
      rmSync(seedFile, { force: true });
      rmSync(join(stateDir, 'mcp-token.json'), { force: true });
      rmSync(peerPersistDir, { recursive: true, force: true });
      rmSync(peerSeedFile, { force: true });
    }
    const server = await startServer({
      appDir: join(repoRoot, 'apps', 'web'),
      stateDir,
      persistDir,
      port: PORT,
      inspectorPort: 9240,
      build: !args.has('skip-build'),
      vars: FEDERATION_VARS,
      log: (line) => {
        if (args.has('verbose') || !line.startsWith('[wrangler]')) log(line);
      },
    });
    origin = server.origin;
    snapshotConfig = server.config;
    stop = server.stop;
  }
  process.on('SIGINT', () => {
    stop();
    stopPeer();
    process.exit(130);
  });

  const results: string[] = [];
  const browser = await chromium.launch({ headless: !args.has('headed') });
  try {
    // Scenes that need an empty instance (the first sign-up becomes the admin) run before seeding.
    const fresh =
      (await new ApiClient(origin).signIn('admin@example.com', 'x').catch(() => false)) === false;
    for (const scene of selected.filter((s) => s.beforeSeed)) {
      if (!fresh && existsSync(seedFile)) {
        results.push(
          `SKIP ${scene.video}/${scene.name}: needs an empty instance (run without --keep-state)`,
        );
        continue;
      }
      log(`● ${scene.video}/${scene.name}`);
      try {
        const r = await recordScene(browser, scene, origin, null);
        results.push(`OK   ${scene.video}/${scene.name} (${r.seconds.toFixed(1)} s)`);
      } catch (e) {
        results.push(`FAIL ${scene.video}/${scene.name}: ${(e as Error).message.split('\n')[0]}`);
      }
    }

    let seedResult: SeedResult;
    if (existsSync(seedFile) && args.has('keep-state')) {
      seedResult = JSON.parse(readFileSync(seedFile, 'utf8')) as SeedResult;
    } else {
      log('seeding demo data…');
      seedResult = await seed(origin, (s) => log(`  ${s}`));
      writeFileSync(seedFile, JSON.stringify(seedResult, null, 2));
    }

    if (args.has('seed-only')) {
      log(`seeded. ${origin} is up (accounts: see record/seed.ts). Ctrl+C to stop.`);
      await new Promise(() => {});
    }

    for (const scene of selected.filter((s) => !s.beforeSeed)) {
      log(`● ${scene.video}/${scene.name}`);
      try {
        const r = await recordScene(browser, scene, origin, seedResult);
        results.push(`OK   ${scene.video}/${scene.name} (${r.seconds.toFixed(1)} s)`);
      } catch (e) {
        results.push(`FAIL ${scene.video}/${scene.name}: ${(e as Error).message.split('\n')[0]}`);
      }
    }
  } finally {
    await browser.close();
    stop();
    stopPeer();
  }
  console.log('\n' + results.join('\n'));
  if (results.some((r) => r.startsWith('FAIL'))) process.exitCode = 1;
}

await main();
