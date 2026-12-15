// Normalizes the audio of rendered videos to about -16 LUFS integrated (true peak <= -1.5 dBTP)
// with a two-pass, linear loudnorm, copying the video stream untouched. The narration dominates
// the measurement, so this sets the speech level; the BGM rides relative to it.
// Usage: node scripts/loudnorm.ts out/intro.mp4 [...]
import { spawnSync } from 'node:child_process';
import { renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const TARGET = { i: -16, tp: -1.5, lra: 11 };

function ffmpeg(args: string[]): string {
  const r = spawnSync(
    join(root, 'node_modules', '.bin', 'remotion'),
    ['ffmpeg', '-hide_banner', ...args],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${(r.stderr || r.stdout).slice(-2000)}`);
  return `${r.stdout}${r.stderr}`;
}

export interface Loudness {
  i: number;
  tp: number;
  lra: number;
  thresh: number;
  offset: number;
}

/** EBU R128 measurement of a file's audio (loudnorm's first pass). */
export function measureLoudness(file: string): Loudness {
  const out = ffmpeg([
    '-i',
    file,
    '-vn',
    '-af',
    `loudnorm=I=${TARGET.i}:TP=${TARGET.tp}:LRA=${TARGET.lra}:print_format=json`,
    '-f',
    'null',
    '-',
  ]);
  const json = JSON.parse(out.slice(out.lastIndexOf('{'), out.lastIndexOf('}') + 1)) as Record<
    string,
    string
  >;
  return {
    i: Number(json.input_i),
    tp: Number(json.input_tp),
    lra: Number(json.input_lra),
    thresh: Number(json.input_thresh),
    offset: Number(json.target_offset),
  };
}

export function normalize(file: string): { before: Loudness; after: Loudness } {
  const before = measureLoudness(file);
  const filter = [
    `loudnorm=I=${TARGET.i}:TP=${TARGET.tp}:LRA=${TARGET.lra}`,
    `measured_I=${before.i}:measured_TP=${before.tp}:measured_LRA=${before.lra}`,
    `measured_thresh=${before.thresh}:offset=${before.offset}:linear=true`,
  ].join(':');
  const tmp = file.replace(/(\.[^.]+)$/, '.norm$1');
  try {
    ffmpeg([
      '-y',
      '-i',
      file,
      '-map',
      '0',
      '-c:v',
      'copy',
      '-af',
      filter,
      '-ar',
      '48000',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      tmp,
    ]);
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
  return { before, after: measureLoudness(file) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const file of process.argv.slice(2)) {
    const { before, after } = normalize(file);
    console.log(
      `${file}: ${before.i} -> ${after.i} LUFS, true peak ${before.tp} -> ${after.tp} dBTP, LRA ${after.lra} LU`,
    );
  }
}
