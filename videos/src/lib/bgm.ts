import { LEAD_SEC } from './timeline.ts';
import type { TimelineEntry } from './types.ts';

/** BGM level while nobody speaks, and under the narration (dB relative to the -16 LUFS track). */
export const BGM_OPEN_DB = -9;
export const BGM_DUCKED_DB = -20;
/** The duck starts this long before speech and lets go this long after it. */
const ATTACK_SEC = 0.35;
const RELEASE_SEC = 0.7;
/** Gaps shorter than this stay ducked, so the music does not pump between sentences. */
const HOLD_GAP_SEC = 1.6;
const FADE_IN_SEC = 2;
const FADE_OUT_SEC = 3;

const toGain = (db: number) => 10 ** (db / 20);

/** Speech windows in frames: [start, end) for each segment with narration, short gaps merged. */
export function speechWindows(entries: TimelineEntry[], fps: number): Array<[number, number]> {
  const windows: Array<[number, number]> = [];
  for (const e of entries) {
    if (!e.text.trim()) continue;
    const start = e.from + Math.round(LEAD_SEC * fps);
    const end = start + Math.round(e.speechSec * fps);
    const last = windows[windows.length - 1];
    if (last && start - last[1] < HOLD_GAP_SEC * fps) last[1] = Math.max(last[1], end);
    else windows.push([start, end]);
  }
  return windows;
}

/**
 * Linear gain of the background music for every frame: ducked under the narration with short
 * ramps, a little louder in the pauses and on cards without speech, faded in and out.
 */
export function bgmGains(entries: TimelineEntry[], fps: number, totalFrames: number): Float32Array {
  const db = new Float32Array(totalFrames).fill(BGM_OPEN_DB);
  const attack = ATTACK_SEC * fps;
  const release = RELEASE_SEC * fps;
  const depth = BGM_DUCKED_DB - BGM_OPEN_DB;
  for (const [start, end] of speechWindows(entries, fps)) {
    for (
      let f = Math.max(0, Math.floor(start - attack));
      f < Math.min(totalFrames, end + release);
      f += 1
    ) {
      const into = f < start ? 1 - (start - f) / attack : f >= end ? 1 - (f - end) / release : 1;
      // Ease the ramps so the level glides rather than steps.
      const amount = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, into)));
      db[f] = Math.min(db[f]!, BGM_OPEN_DB + depth * amount);
    }
  }
  const gains = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f += 1) {
    const fadeIn = Math.min(1, f / (FADE_IN_SEC * fps));
    const fadeOut = Math.min(1, (totalFrames - 1 - f) / (FADE_OUT_SEC * fps));
    gains[f] = toGain(db[f]!) * Math.min(fadeIn, fadeOut) ** 2;
  }
  return gains;
}
