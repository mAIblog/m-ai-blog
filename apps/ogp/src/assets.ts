// Fonts and Twemoji from the OGP_ASSETS bucket, loaded on first use and kept in memory.
import type { Font } from 'satori/standalone';
import { coveredCodePoints } from './cmap.ts';
import { twemojiCode } from './text.ts';

export interface FontSet {
  fonts: Font[];
  /** Whether any of the fonts has a glyph for the code point. */
  covered(codePoint: number): boolean;
}

const FONT_FILES: Array<{ key: string; name: string; weight: Font['weight'] }> = [
  { key: 'fonts/NotoSansJP-700-subset.ttf', name: 'Noto Sans JP', weight: 700 },
  { key: 'fonts/NotoSansJP-500-subset.ttf', name: 'Noto Sans JP', weight: 500 },
  { key: 'fonts/BarlowCondensed-500.ttf', name: 'Barlow Condensed', weight: 500 },
  { key: 'fonts/BarlowCondensed-600.ttf', name: 'Barlow Condensed', weight: 600 },
  { key: 'fonts/BarlowCondensed-700.ttf', name: 'Barlow Condensed', weight: 700 },
];

export class MissingAssetError extends Error {}

let fontSet: Promise<FontSet> | null = null;

/** The fonts of this isolate: read from R2 once (about 5.5 MB), then served from memory. */
export function loadFonts(bucket: R2Bucket): Promise<FontSet> {
  fontSet ??= readFonts(bucket).catch((error: unknown) => {
    fontSet = null; // retry on the next request
    throw error;
  });
  return fontSet;
}

async function readFonts(bucket: R2Bucket): Promise<FontSet> {
  const data = await Promise.all(
    FONT_FILES.map(async (f) => {
      const object = await bucket.get(f.key);
      if (!object) throw new MissingAssetError(`missing ${f.key} in OGP_ASSETS`);
      return object.arrayBuffer();
    }),
  );
  const covered = new Set<number>();
  // One weight per family is enough: the weights share their character set.
  for (const i of [0, 2])
    for (const cp of coveredCodePoints(data[i] as ArrayBuffer)) covered.add(cp);
  return {
    fonts: FONT_FILES.map((f, i) => ({
      name: f.name,
      weight: f.weight,
      style: 'normal' as const,
      data: data[i] as ArrayBuffer,
    })),
    covered: (cp) => covered.has(cp),
  };
}

const EMOJI_CACHE_SIZE = 256;
const emojiCache = new Map<string, string | null>();

/** Twemoji SVG of an emoji as a data URI; null when the bucket has none for it. */
export async function loadEmoji(bucket: R2Bucket, emoji: string): Promise<string | null> {
  const code = twemojiCode(emoji);
  if (!/^[0-9a-f-]{1,80}$/.test(code)) return null;
  const cached = emojiCache.get(code);
  if (cached !== undefined) return cached;
  const object = await bucket.get(`emoji/${code}.svg`);
  const uri = object
    ? `data:image/svg+xml;base64,${toBase64(new Uint8Array(await object.arrayBuffer()))}`
    : null;
  if (emojiCache.size >= EMOJI_CACHE_SIZE) {
    const oldest = emojiCache.keys().next().value;
    if (oldest !== undefined) emojiCache.delete(oldest);
  }
  emojiCache.set(code, uri);
  return uri;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
