import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

export interface ServerOptions {
  appDir: string;
  /** Where the build snapshot and the local state (D1, KV, R2, queues) live. */
  stateDir: string;
  persistDir: string;
  port: number;
  /** Inspector port of wrangler dev (needs to differ when two instances run). */
  inspectorPort?: number;
  build: boolean;
  /** Reuse a build snapshot made by another startServer call instead of copying dist again. */
  snapshot?: string;
  /** Extra --var flags. */
  vars?: Record<string, string>;
  log: (line: string) => void;
}

const run = (cmd: string, args: string[], cwd: string) => {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', env: process.env });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status})`);
};

export async function waitForHealth(origin: string, timeoutMs = 120_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < until) {
    try {
      const res = await fetch(`${origin}/api/health`);
      if (res.ok) return;
      last = String(res.status);
    } catch (e) {
      last = (e as Error).message;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`server at ${origin} did not become healthy (${last})`);
}

/**
 * Copies apps/web/dist into the state dir so that a rebuild of apps/web (by someone else, while
 * recording) does not reload the server under us. Returns the copied wrangler.json.
 */
function snapshotBuild(appDir: string, stateDir: string): string {
  const source = join(appDir, 'dist');
  const target = join(stateDir, 'app', 'dist');
  if (!existsSync(join(source, 'server', 'wrangler.json'))) {
    throw new Error('apps/web/dist is missing: run without --skip-build');
  }
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true });
  const configPath = join(target, 'server', 'wrangler.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
    d1_databases?: Array<{ migrations_dir?: string }>;
  };
  for (const db of config.d1_databases ?? []) {
    if (db.migrations_dir) db.migrations_dir = resolve(source, 'server', db.migrations_dir);
  }
  writeFileSync(configPath, JSON.stringify(config));
  // wrangler reads .dev.vars next to the config it is given.
  if (existsSync(join(appDir, '.dev.vars')))
    copyFileSync(join(appDir, '.dev.vars'), join(target, 'server', '.dev.vars'));
  return configPath;
}

/**
 * Builds apps/web (waku build), snapshots the build and serves it with `wrangler dev`, keeping all
 * local state in persistDir so the developer's own .wrangler state is untouched.
 */
export async function startServer(
  opts: ServerOptions,
): Promise<{ origin: string; config: string; stop: () => void }> {
  const root = join(opts.appDir, '..', '..');
  mkdirSync(opts.persistDir, { recursive: true });
  if (opts.build) {
    opts.log('building apps/web (pnpm build)…');
    run('pnpm', ['build'], root);
  }
  const config = opts.snapshot ?? snapshotBuild(opts.appDir, opts.stateDir);
  const hasSecret = existsSync(join(opts.appDir, '.dev.vars'));

  opts.log(`applying migrations to ${opts.persistDir}…`);
  run(
    'pnpm',
    [
      'exec',
      'wrangler',
      'd1',
      'migrations',
      'apply',
      'DB',
      '--local',
      '--config',
      config,
      '--persist-to',
      opts.persistDir,
    ],
    opts.appDir,
  );

  const origin = `http://localhost:${opts.port}`;
  const child: ChildProcess = spawn(
    'pnpm',
    [
      'exec',
      'wrangler',
      'dev',
      '--config',
      config,
      '--port',
      String(opts.port),
      '--persist-to',
      opts.persistDir,
      ...(opts.inspectorPort ? ['--inspector-port', String(opts.inspectorPort)] : []),
      ...Object.entries(opts.vars ?? {}).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
      '--var',
      `BETTER_AUTH_URL:${origin}`,
      '--var',
      // Queue mode, so approval starts the grace period (the scenes show the cancellable schedule).
      'PUBLISH_MODE:queue',
      // Fresh local state: the first demo sign-up becomes the admin (ignored on non-local URLs).
      '--var',
      'ALLOW_INSECURE_LOCAL_BOOTSTRAP:true',
      // Without apps/web/.dev.vars the worker would have no auth secret; use a demo-only one.
      ...(hasSecret ? [] : ['--var', 'BETTER_AUTH_SECRET:videos-demo-secret-0123456789abcdef']),
      '--show-interactive-dev-session=false',
    ],
    { cwd: opts.appDir, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const forward = (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n'))
      if (line.trim()) opts.log(`[wrangler] ${line}`);
  };
  child.stdout?.on('data', forward);
  child.stderr?.on('data', forward);
  const exited = new Promise<never>((_, reject) =>
    child.once('exit', (code) => reject(new Error(`wrangler dev exited (${code})`))),
  );
  exited.catch(() => undefined);
  await Promise.race([waitForHealth(origin), exited]);
  return {
    origin,
    config,
    stop: () => {
      if (child.exitCode === null) child.kill('SIGINT');
    },
  };
}
