import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readManifest, wavDurationSec } from '../scripts/prepare-assets.ts';
import { BGM_DUCKED_DB, BGM_OPEN_DB, bgmGains, speechWindows } from '../src/lib/bgm.ts';
import { cameraAt, cameraTransform } from '../src/lib/camera.ts';
import { terminalAt } from '../src/lib/terminal.ts';
import {
  buildTimeline,
  estimateDurationSec,
  subtitleChunks,
  validateStoryboard,
} from '../src/lib/timeline.ts';
import {
  type TimelineEntry,
  VIDEO_IDS,
  type Narration,
  type Storyboard,
} from '../src/lib/types.ts';

const root = join(import.meta.dirname, '..');
const load = <T>(path: string): T => JSON.parse(readFileSync(join(root, path), 'utf8')) as T;

for (const video of VIDEO_IDS) {
  test(`${video}: storyboard covers the narration in order`, () => {
    const narration = load<Narration>(`narration/${video}.json`);
    const storyboard = load<Storyboard>(`storyboard/${video}.json`);
    assert.equal(storyboard.video, video);
    assert.deepEqual(validateStoryboard(narration, storyboard), []);
    const { entries, durationInFrames } = buildTimeline(narration, storyboard);
    assert.equal(entries.length, narration.segments.length);
    assert.equal(entries.at(-1)!.from + entries.at(-1)!.durationInFrames, durationInFrames);
    assert.equal(entries[0]!.type, 'title');
    assert.equal(entries.at(-1)!.type, 'ending');
  });
}

test('estimate: about 7 characters per second plus 0.4 s', () => {
  assert.equal(estimateDurationSec('あいうえおかきくけこさしすせ'), 2 + 0.4);
});

test('manifest durations win over the estimate; recording offsets continue per source', () => {
  const narration: Narration = {
    title: 't',
    segments: [
      { id: 'x-01', text: 'あ'.repeat(70) },
      { id: 'x-02', text: 'い'.repeat(7) },
      { id: 'x-03', text: 'う'.repeat(7) },
    ],
  };
  const storyboard = {
    video: 'usage',
    title: 't',
    segments: [
      { id: 'x-01', scene: 'editor', type: 'recording', offsetSec: 2 },
      { id: 'x-02', scene: 'editor', type: 'recording' },
      { id: 'x-03', scene: 'other', type: 'recording', source: 'intro/other' },
    ],
  } as Storyboard;
  const index = {
    durations: { usage: { 'x-01': 3 } },
    audio: { usage: { 'x-01': 'media/audio/usage/x-01.wav' } },
    recordings: { 'usage/editor': 'media/recordings/usage/editor.webm' },
  };
  const { entries } = buildTimeline(narration, storyboard, index, 30);
  const [a, b, c] = entries;
  assert.equal(a!.durationSource, 'manifest');
  assert.equal(a!.durationInFrames, Math.ceil((3 + 0.25 + 0.35) * 30));
  assert.equal(a!.audio, 'media/audio/usage/x-01.wav');
  assert.equal(b!.durationSource, 'estimate');
  assert.equal(b!.recordingOffsetSec, 2 + a!.durationInFrames / 30);
  assert.equal(b!.sceneChanged, false);
  assert.equal(c!.recording, null);
  assert.equal(c!.source, 'intro/other');
  assert.equal(c!.sceneChanged, true);
});

test('offsetMark starts a segment at a recorder mark', () => {
  const narration: Narration = { title: 't', segments: [{ id: 'y-01', text: 'あ' }] };
  const storyboard = {
    video: 'usage',
    segments: [
      { id: 'y-01', scene: 'editor', type: 'recording', offsetMark: 'body', offsetSec: -0.5 },
    ],
  } as Storyboard;
  const index = {
    durations: {},
    audio: {},
    recordings: { 'usage/editor': 'media/recordings/usage/editor.webm' },
    recordingDurations: { 'usage/editor': 20 },
    marks: { 'usage/editor': { body: 10 } },
  };
  const [entry] = buildTimeline(narration, storyboard, index).entries;
  assert.equal(entry!.recordingOffsetSec, 9.5);
  assert.equal(entry!.recordingDurationSec, 20);
  // Without the mark it falls back to offsetSec (clamped at 0).
  assert.equal(buildTimeline(narration, storyboard).entries[0]!.recordingOffsetSec, 0);
});

test('zoom and highlights can name boxes captured by the recorder', () => {
  const narration: Narration = { title: 't', segments: [{ id: 'z-01', text: 'あ' }] };
  const storyboard = {
    video: 'usage',
    segments: [
      {
        id: 'z-01',
        scene: 'editor',
        type: 'recording',
        zoom: [
          { atSec: 1, zoom: 2, box: 'toolbar' },
          { atSec: 2, zoom: 1, box: 'missing' },
        ],
        highlights: [{ fromSec: 0, toSec: 1, box: 'toolbar', label: 'x' }],
      },
    ],
  } as Storyboard;
  const index = {
    durations: {},
    audio: {},
    recordings: {},
    boxes: { 'usage/editor': { toolbar: { x: 100, y: 200, w: 300, h: 40 } } },
  };
  const [entry] = buildTimeline(narration, storyboard, index).entries;
  assert.deepEqual(entry!.zoom, [{ atSec: 1, zoom: 2, x: 250, y: 220 }]);
  assert.deepEqual(entry!.highlights, [
    { fromSec: 0, toSec: 1, label: 'x', x: 88, y: 188, w: 324, h: 64 },
  ]);
});

test('playbackRate and mark-relative highlights follow the recording', () => {
  const narration: Narration = { title: 't', segments: [{ id: 'p-01', text: 'あいうえお' }] };
  const storyboard = {
    video: 'usage',
    segments: [
      {
        id: 'p-01',
        scene: 'fed',
        type: 'recording',
        offsetMark: 'start',
        playbackRate: 2,
        minSec: 10,
        highlights: [{ mark: 'later', fromSec: 0.5, toSec: 1.5, x: 0, y: 0, w: 10, h: 10 }],
      },
    ],
  } as Storyboard;
  const index = {
    durations: { usage: { 'p-01': 2 } },
    audio: {},
    recordings: {},
    marks: { 'usage/fed': { start: 4, later: 10 } },
  };
  const [entry] = buildTimeline(narration, storyboard, index).entries;
  assert.equal(entry!.playbackRate, 2);
  assert.equal(entry!.speechSec, 2);
  assert.equal(entry!.durationSec, 10);
  // "later" is 6 s of recording after the start, 3 s of video at double speed.
  assert.deepEqual(
    entry!.highlights.map((h) => [h.fromSec, h.toSec]),
    [[3.5, 4.5]],
  );
});

test('caption replaces the narration text in the subtitle only', () => {
  const narration: Narration = {
    title: 't',
    segments: [
      { id: 'c-01', text: 'ノードの二十四以降', caption: 'Node.js 24以降' },
      { id: 'c-02', text: 'そのまま' },
    ],
  };
  const storyboard = {
    video: 'setup',
    segments: [
      { id: 'c-01', scene: 'a', type: 'terminal', terminal: { steps: [] } },
      { id: 'c-02', scene: 'b', type: 'terminal', terminal: { steps: [] } },
    ],
  } as Storyboard;
  const [a, b] = buildTimeline(narration, storyboard).entries;
  assert.equal(a!.caption, 'Node.js 24以降');
  assert.equal(a!.text, 'ノードの二十四以降');
  assert.equal(b!.caption, 'そのまま');
});

test('bgm ducks under speech, holds short gaps and fades at both ends', () => {
  const entry = (id: string, from: number, speechSec: number, text = 'x') =>
    ({ id, from, speechSec, text }) as TimelineEntry;
  const fps = 30;
  // Speech 1: frames 8..68, speech 2 after a 0.5 s gap, speech 3 after a long pause.
  const entries = [entry('a', 0, 2), entry('b', 75, 2), entry('c', 400, 2), entry('d', 600, 0, '')];
  assert.deepEqual(speechWindows(entries, fps), [
    [8, 143],
    [408, 468],
  ]);
  const g = bgmGains(entries, fps, 900);
  const db = (f: number) => 20 * Math.log10(g[f]!);
  assert.equal(g[0], 0);
  assert.equal(g[899], 0);
  assert.ok(Math.abs(db(100) - BGM_DUCKED_DB) < 0.01, 'ducked inside merged speech');
  assert.ok(Math.abs(db(300) - BGM_OPEN_DB) < 0.01, 'open in the long pause');
  assert.ok(db(145) > BGM_DUCKED_DB && db(145) < BGM_OPEN_DB, 'releasing after speech');
});

test('subtitle chunks split at sentences and at a comma near the middle', () => {
  const chunks = subtitleChunks(
    'mAIblogは、AIと一緒に推敲して、あなたが確かめてから公開できる、セルフホスト型のブログ基盤です。次の文。',
  );
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every((c) => [...c].length <= 38));
  assert.equal(chunks.at(-1), '次の文。');
});

test('camera eases between keyframes and never shows outside the recording', () => {
  const keys = [{ atSec: 2, zoom: 2, x: 0, y: 0 }];
  assert.deepEqual(cameraAt(keys, 0), { zoom: 1, x: 960, y: 540, atSec: 0 });
  assert.equal(cameraAt(keys, 2).zoom, 2);
  const t = cameraTransform({ zoom: 2, x: 0, y: 0 }, { width: 1536, height: 864 });
  assert.equal(t.tx, 0);
  assert.equal(t.ty, 0);
  const end = cameraTransform({ zoom: 2, x: 1920, y: 1080 }, { width: 1536, height: 864 });
  assert.equal(end.tx, 1536 - 1920 * end.scale);
});

test('terminal types commands and speeds up to fit the segment', () => {
  const steps = [{ cmd: 'pnpm install', output: ['done'] }];
  assert.equal(terminalAt(steps, 0, 10).length, 0);
  const done = terminalAt(steps, 9, 10);
  assert.deepEqual(
    done.map((l) => [l.kind, l.visible]),
    [
      ['cmd', 12],
      ['output', 4],
    ],
  );
  const long = Array.from({ length: 20 }, (_, i) => ({ cmd: `echo ${i}`, output: [String(i)] }));
  assert.equal(terminalAt(long, 0.86 * 5, 5).length, 40);
});

test('manifest formats and WAV header parsing', () => {
  assert.deepEqual(readManifest({ intro: { 'intro-01': { durationSec: 2 }, 'intro-02': 3 } }), {
    intro: { 'intro-01': 2, 'intro-02': 3 },
  });
  assert.deepEqual(readManifest({ segments: [{ id: 'usage-01', durationSec: 4 }] }), {
    usage: { 'usage-01': 4 },
  });
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt32LE(48000, 28);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(96000, 40);
  assert.equal(wavDurationSec(header), 2);
});
