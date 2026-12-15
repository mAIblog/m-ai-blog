// Links narration audio and screen recordings into public/media/ and writes public/media/index.json,
// which the compositions read (calculateMetadata) to size each segment and find its media.
// Usage: node scripts/prepare-assets.ts
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VIDEO_IDS, type AssetIndex, type Box } from '../src/lib/types.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const media = join(root, 'public', 'media');
const AUDIO_EXT = ['.wav', '.mp3'];
const VIDEO_EXT = ['.webm', '.mp4'];

/** Hard link (cheap, same volume) or copy into public/media. */
function place(src: string, dest: string): void {
  mkdirSync(dirname(dest), { recursive: true });
  try {
    linkSync(src, dest);
  } catch {
    copyFileSync(src, dest);
  }
}

/** Duration of a PCM/float WAV from its header, or null when it cannot be read. */
export function wavDurationSec(buf: Buffer): number | null {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE')
    return null;
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ') byteRate = buf.readUInt32LE(offset + 16);
    if (id === 'data') return byteRate > 0 ? size / byteRate : null;
    offset += 8 + size + (size % 2);
  }
  return null;
}

/**
 * Accepted manifest shapes (videos/audio/manifest.json):
 *   { "intro": { "intro-01": { "durationSec": 2.1 } | 2.1, ... }, ... }
 *   { "segments": [{ "id": "intro-01", "video"?: "intro", "durationSec": 2.1 }, ...] }
 */
export function readManifest(json: unknown): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  const put = (video: string, id: string, value: unknown) => {
    const sec =
      typeof value === 'number' ? value : (value as { durationSec?: unknown } | null)?.durationSec;
    if (typeof sec === 'number' && Number.isFinite(sec) && sec > 0) (out[video] ??= {})[id] = sec;
  };
  if (!json || typeof json !== 'object') return out;
  const segments = (json as { segments?: unknown }).segments;
  if (Array.isArray(segments)) {
    for (const s of segments as Array<{ id?: unknown; video?: unknown }>) {
      if (typeof s?.id !== 'string') continue;
      put(typeof s.video === 'string' ? s.video : s.id.split('-')[0]!, s.id, s);
    }
  }
  for (const [video, entries] of Object.entries(json)) {
    if (video === 'segments' || !entries || typeof entries !== 'object') continue;
    for (const [id, value] of Object.entries(entries as Record<string, unknown>))
      put(video, id, value);
  }
  return out;
}

/** Container duration via Remotion's bundled ffprobe, or null. */
function mediaDurationSec(file: string): number | null {
  const r = spawnSync(
    join(root, 'node_modules', '.bin', 'remotion'),
    ['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { encoding: 'utf8' },
  );
  const sec = Number.parseFloat(r.stdout ?? '');
  return Number.isFinite(sec) && sec > 0 ? sec : null;
}

const listFiles = (dir: string, exts: string[]) =>
  existsSync(dir)
    ? readdirSync(dir).filter(
        (f) => exts.some((e) => f.toLowerCase().endsWith(e)) && statSync(join(dir, f)).isFile(),
      )
    : [];

function main(): void {
  rmSync(media, { recursive: true, force: true });
  mkdirSync(media, { recursive: true });

  const manifestPath = join(root, 'audio', 'manifest.json');
  const manifest = existsSync(manifestPath)
    ? readManifest(JSON.parse(readFileSync(manifestPath, 'utf8')))
    : {};
  const index: AssetIndex = {
    durations: manifest,
    audio: {},
    recordings: {},
    recordingDurations: {},
    marks: {},
    boxes: {},
    bgm: {},
  };
  const report: string[] = [];

  for (const video of VIDEO_IDS) {
    const audioDir = join(root, 'audio', video);
    for (const f of listFiles(audioDir, AUDIO_EXT)) {
      const id = f.replace(/\.[^.]+$/, '');
      const rel = `media/audio/${video}/${f}`;
      place(join(audioDir, f), join(root, 'public', rel));
      (index.audio[video] ??= {})[id] = rel;
      if (index.durations[video]?.[id] === undefined && f.endsWith('.wav')) {
        const sec = wavDurationSec(readFileSync(join(audioDir, f)));
        if (sec) (index.durations[video] ??= {})[id] = sec;
      }
    }
    const recDir = join(root, 'recordings', video);
    for (const f of listFiles(recDir, VIDEO_EXT)) {
      const scene = f.replace(/\.[^.]+$/, '');
      const key = `${video}/${scene}`;
      // Prefer mp4 when both exist (an edited export next to the raw webm).
      if (index.recordings[key]?.endsWith('.mp4')) continue;
      const rel = `media/recordings/${video}/${f}`;
      place(join(recDir, f), join(root, 'public', rel));
      index.recordings[key] = rel;
      const sec = mediaDurationSec(join(recDir, f));
      if (sec) index.recordingDurations![key] = sec;
      const marksFile = join(recDir, `${scene}.marks.json`);
      if (existsSync(marksFile)) {
        index.marks![key] = JSON.parse(readFileSync(marksFile, 'utf8')) as Record<string, number>;
      }
      const boxesFile = join(recDir, `${scene}.boxes.json`);
      if (existsSync(boxesFile)) {
        index.boxes![key] = JSON.parse(readFileSync(boxesFile, 'utf8')) as Record<string, Box>;
      }
    }
    report.push(
      `${video}: audio ${Object.keys(index.audio[video] ?? {}).length}, durations ${Object.keys(index.durations[video] ?? {}).length}, recordings ${Object.keys(index.recordings).filter((k) => k.startsWith(`${video}/`)).length}`,
    );
  }

  const bgmDir = join(root, 'audio', 'bgm');
  for (const f of listFiles(bgmDir, AUDIO_EXT)) {
    const video = f.replace(/\.[^.]+$/, '');
    if (!(VIDEO_IDS as readonly string[]).includes(video)) continue;
    const rel = `media/bgm/${f}`;
    place(join(bgmDir, f), join(root, 'public', rel));
    index.bgm![video] = rel;
  }
  report.push(`bgm: ${Object.keys(index.bgm!).join(', ') || 'none (node scripts/make-bgm.ts)'}`);

  writeFileSync(join(media, 'index.json'), JSON.stringify(index, null, 2));
  console.log(`wrote ${relative(root, join(media, 'index.json'))}`);
  for (const line of report) console.log(`  ${line}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
