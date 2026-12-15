// Synthesizes the original background music for the three videos (no samples, no third-party
// music): soft pad, sparse electric-piano notes and light lo-fi percussion, written to
// audio/bgm/<video>.wav and normalized to about -16 LUFS. The composition ducks it under the
// narration (src/lib/bgm.ts).
// Usage: node scripts/make-bgm.ts [intro|usage|setup ...]
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTimeline, EMPTY_INDEX } from '../src/lib/timeline.ts';
import { measureLoudness } from './loudnorm.ts';
import {
  VIDEO_IDS,
  type AssetIndex,
  type Narration,
  type Storyboard,
  type VideoId,
} from '../src/lib/types.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SR = 44100;
const TARGET_LUFS = -16;

interface Style {
  bpm: number;
  seed: number;
  /** Chords as MIDI notes, two bars each. */
  chords: number[][];
  /** Chance that an eighth note gets a key note. */
  keyDensity: number;
  /** Pad brightness (one-pole low-pass cutoff, Hz). */
  padCutoff: number;
  fallbackSec: number;
}

const STYLES: Record<VideoId, Style> = {
  // A little brighter: D major, more key notes.
  intro: {
    bpm: 92,
    seed: 11,
    chords: [
      [50, 57, 61, 64, 66],
      [47, 54, 57, 62, 66],
      [43, 50, 54, 57, 62],
      [45, 52, 57, 59, 64],
    ],
    keyDensity: 0.42,
    padCutoff: 1800,
    fallbackSec: 75,
  },
  usage: {
    bpm: 86,
    seed: 23,
    chords: [
      [41, 48, 52, 57, 60],
      [38, 45, 48, 53, 57],
      [46, 53, 57, 60, 65],
      [48, 55, 58, 62, 67],
    ],
    keyDensity: 0.3,
    padCutoff: 1400,
    fallbackSec: 280,
  },
  setup: {
    bpm: 82,
    seed: 37,
    chords: [
      [45, 52, 55, 59, 64],
      [41, 48, 52, 55, 60],
      [36, 43, 47, 52, 55],
      [43, 50, 53, 57, 62],
    ],
    keyDensity: 0.26,
    padCutoff: 1200,
    fallbackSec: 150,
  },
};

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Small deterministic PRNG (mulberry32), so a rerun gives the same track. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function videoLengthSec(video: VideoId, style: Style): number {
  const indexFile = join(root, 'public', 'media', 'index.json');
  const index = existsSync(indexFile)
    ? ({ ...EMPTY_INDEX, ...JSON.parse(readFileSync(indexFile, 'utf8')) } as AssetIndex)
    : EMPTY_INDEX;
  try {
    const narration = JSON.parse(
      readFileSync(join(root, 'narration', `${video}.json`), 'utf8'),
    ) as Narration;
    const storyboard = JSON.parse(
      readFileSync(join(root, 'storyboard', `${video}.json`), 'utf8'),
    ) as Storyboard;
    return buildTimeline(narration, storyboard, index).durationInFrames / 30 + 4;
  } catch {
    return style.fallbackSec;
  }
}

function synthesize(style: Style, seconds: number): [Float32Array, Float32Array] {
  const n = Math.ceil(seconds * SR);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const sendL = new Float32Array(n);
  const sendR = new Float32Array(n);
  const rand = rng(style.seed);
  const beat = 60 / style.bpm;
  const bar = beat * 4;
  const chordSec = bar * 2;
  const bars = Math.ceil(seconds / bar);

  // Pad: each chord tone as a few slightly detuned partials, slow swell, crossfading chords.
  const lp = Math.exp((-2 * Math.PI * style.padCutoff) / SR);
  for (let c = 0; c * chordSec < seconds; c += 1) {
    const chord = style.chords[c % style.chords.length]!;
    const start = Math.floor(c * chordSec * SR);
    const len = Math.floor((chordSec + 2.5) * SR);
    for (const [v, note] of chord.entries()) {
      const f = hz(note + 12);
      const pan = 0.5 + (v / (chord.length - 1) - 0.5) * 0.6;
      const level = 0.05 / Math.sqrt(chord.length);
      let z = 0;
      for (let i = 0; i < len && start + i < n; i += 1) {
        const t = i / SR;
        const env = Math.min(1, t / 1.6) * Math.min(1, Math.max(0, (chordSec + 2.5 - t) / 2.5));
        const wob = 1 + 0.0015 * Math.sin(2 * Math.PI * 0.21 * t + v);
        const ph = 2 * Math.PI * f * wob * t;
        const x =
          Math.sin(ph) +
          0.35 * Math.sin(ph * 1.003 + 1.1) +
          0.18 * Math.sin(2 * ph * 0.998) +
          0.08 * Math.sin(3 * ph);
        z = (1 - lp) * x + lp * z;
        const s = z * env * level;
        L[start + i]! += s * (1 - pan);
        R[start + i]! += s * pan;
        sendL[start + i]! += s * (1 - pan) * 0.6;
        sendR[start + i]! += s * pan * 0.6;
      }
    }
    // A soft sub note under the chord root.
    const root = hz(chord[0]! - 12);
    for (let i = 0; i < len && start + i < n; i += 1) {
      const t = i / SR;
      const env = Math.min(1, t / 0.8) * Math.min(1, Math.max(0, (chordSec + 1 - t) / 1.5));
      const s = Math.sin(2 * Math.PI * root * t) * env * 0.035;
      L[start + i]! += s;
      R[start + i]! += s;
    }
  }

  // Sections: pad only for 4 bars, then keys, then percussion; the last 4 bars thin out again.
  const keysFrom = 4;
  const drumsFrom = 8;
  const outroFrom = bars - 4;

  // Keys: sparse electric-piano notes on eighths from the chord tones, an octave up.
  for (let b = keysFrom; b < bars; b += 1) {
    const chord = style.chords[Math.floor((b * bar) / chordSec) % style.chords.length]!;
    for (let e = 0; e < 8; e += 1) {
      const density = b >= outroFrom ? style.keyDensity * 0.5 : style.keyDensity;
      if (rand() > density) continue;
      const swing = e % 2 === 1 ? beat * 0.08 : 0;
      const at = b * bar + (e * beat) / 2 + swing;
      const note =
        chord[1 + Math.floor(rand() * (chord.length - 1))]! + 12 + (rand() < 0.25 ? 12 : 0);
      const f = hz(note);
      const vel = 0.035 + rand() * 0.03;
      const pan = 0.3 + rand() * 0.4;
      const start = Math.floor(at * SR);
      const len = Math.floor(1.8 * SR);
      for (let i = 0; i < len && start + i < n; i += 1) {
        const t = i / SR;
        const env = Math.min(1, t / 0.006) * Math.exp(-t * 2.4);
        const ph = 2 * Math.PI * f * t;
        const x =
          Math.sin(ph + 0.4 * Math.exp(-t * 6) * Math.sin(2 * ph)) + 0.12 * Math.sin(2 * ph);
        const s = x * env * vel;
        L[start + i]! += s * (1 - pan);
        R[start + i]! += s * pan;
        sendL[start + i]! += s * (1 - pan) * 0.9;
        sendR[start + i]! += s * pan * 0.9;
      }
    }
  }

  // Percussion: soft kick on 1 and 3, quiet rim on 2 and 4, light hats on the off-beats.
  let noiseLp = 0;
  const noise = () => rand() * 2 - 1;
  for (let b = drumsFrom; b < outroFrom; b += 1) {
    for (let q = 0; q < 4; q += 1) {
      const at = b * bar + q * beat;
      const start = Math.floor(at * SR);
      if (q === 0 || q === 2) {
        const len = Math.floor(0.35 * SR);
        let ph = 0;
        for (let i = 0; i < len && start + i < n; i += 1) {
          const t = i / SR;
          ph += (2 * Math.PI * (45 + 70 * Math.exp(-t * 28))) / SR;
          const s = Math.sin(ph) * Math.exp(-t * 9) * 0.11;
          L[start + i]! += s;
          R[start + i]! += s;
        }
      } else {
        const len = Math.floor(0.12 * SR);
        for (let i = 0; i < len && start + i < n; i += 1) {
          const t = i / SR;
          const x = noise();
          noiseLp = 0.6 * noiseLp + 0.4 * x;
          const s = (noiseLp + 0.3 * Math.sin(2 * Math.PI * 330 * t)) * Math.exp(-t * 38) * 0.025;
          L[start + i]! += s * 0.55;
          R[start + i]! += s * 0.45;
          sendL[start + i]! += s * 0.5;
          sendR[start + i]! += s * 0.5;
        }
      }
      // Off-beat hat (high-passed noise), with a little swing.
      const hatAt = Math.floor((at + beat / 2 + beat * 0.08) * SR);
      const vel = 0.008 + rand() * 0.008;
      let prev = 0;
      for (let i = 0; i < Math.floor(0.05 * SR) && hatAt + i < n; i += 1) {
        const t = i / SR;
        const x = noise();
        const hp = x - prev;
        prev = x;
        const s = hp * Math.exp(-t * 70) * vel;
        L[hatAt + i]! += s * 0.4;
        R[hatAt + i]! += s * 0.6;
      }
    }
  }

  // Room: four damped feedback combs per side on the send bus.
  const combs = [1557, 1617, 1491, 1422];
  for (const [ch, send, out, spread] of [
    [0, sendL, L, 0],
    [1, sendR, R, 23],
  ] as const) {
    void ch;
    for (const size of combs) {
      const d = size + spread;
      const buf = new Float32Array(d);
      let idx = 0;
      let damp = 0;
      for (let i = 0; i < n; i += 1) {
        const y = buf[idx]!;
        damp = 0.7 * y + 0.3 * damp;
        buf[idx] = send[i]! + damp * 0.8;
        out[i]! += y * 0.11;
        idx = (idx + 1) % d;
      }
    }
  }

  // Faint tape hiss.
  let hiss = 0;
  for (let i = 0; i < n; i += 1) {
    hiss = 0.97 * hiss + 0.03 * noise();
    L[i]! += hiss * 0.004;
    R[i]! += hiss * 0.004;
  }
  return [L, R];
}

function wav16(L: Float32Array, R: Float32Array, gain: number): Buffer {
  const n = L.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write('WAVEfmt ', 8, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i += 1) {
    // Gentle soft clip keeps any stray peak round.
    const l = Math.tanh(L[i]! * gain);
    const r = Math.tanh(R[i]! * gain);
    buf.writeInt16LE(Math.round(l * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(r * 32767), 46 + i * 4);
  }
  return buf;
}

function main(): void {
  const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const videos = (wanted.length > 0 ? wanted : VIDEO_IDS) as VideoId[];
  const outDir = join(root, 'audio', 'bgm');
  mkdirSync(outDir, { recursive: true });
  for (const video of videos) {
    const style = STYLES[video];
    const seconds = videoLengthSec(video, style);
    const [L, R] = synthesize(style, seconds);
    const file = join(outDir, `${video}.wav`);
    const tmp = join(outDir, `.${video}.tmp.wav`);
    writeFileSync(tmp, wav16(L, R, 1));
    const before = measureLoudness(tmp);
    const gain = 10 ** ((TARGET_LUFS - before.i) / 20);
    writeFileSync(file, wav16(L, R, gain));
    rmSync(tmp, { force: true });
    const after = measureLoudness(file);
    console.log(
      `${video}: ${seconds.toFixed(1)} s, ${style.bpm} BPM -> ${file} (${after.i} LUFS, true peak ${after.tp} dBTP)`,
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
