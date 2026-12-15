// satori (standalone, layout.wasm) -> SVG -> resvg-wasm -> PNG.
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm';
import satori, { init as initSatori } from 'satori/standalone';
import layoutWasm from 'satori/layout.wasm';
import { loadEmoji, loadFonts } from './assets.ts';
import { blogCard, HEIGHT, postCard, WIDTH } from './card.ts';
import { PALETTES } from './palette.ts';
import type { Card, RenderRequest } from './protocol.ts';
import { isEmoji, replaceUncovered } from './text.ts';

let ready: Promise<void> | null = null;
const prepare = (): Promise<void> =>
  (ready ??= Promise.all([initSatori(layoutWasm), initWasm(resvgWasm)]).then(() => undefined));

const graphemes = (text: string): string[] =>
  Array.from(new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(text), (s) => s.segment);

/** Every text of the card, after replacing characters no font has (see replaceUncovered). */
function coverCard(card: Card, covered: (cp: number) => boolean): Card {
  const fix = (s: string): string => replaceUncovered(s, covered);
  return card.kind === 'post'
    ? {
        ...card,
        title: fix(card.title),
        blogName: fix(card.blogName),
        handle: fix(card.handle),
        topics: card.topics.map(fix),
      }
    : {
        ...card,
        title: fix(card.title),
        description: card.description === null ? null : fix(card.description),
        handle: fix(card.handle),
      };
}

/**
 * Emoji inside the texts become Twemoji images (satori graphemeImages); an emoji the bucket has
 * no SVG for is left out rather than drawn as a box.
 */
async function emojiImages(
  bucket: R2Bucket,
  card: Card,
): Promise<{ card: Card; images: Record<string, string> }> {
  const texts = card.kind === 'post' ? [card.title, card.blogName, ...card.topics] : [card.title];
  if (card.kind === 'blog' && card.description) texts.push(card.description);
  const found = new Set(texts.flatMap((t) => graphemes(t).filter(isEmoji)));
  const images: Record<string, string> = {};
  for (const emoji of found) {
    const src = await loadEmoji(bucket, emoji);
    if (src) images[emoji] = src;
  }
  const strip = (s: string): string =>
    graphemes(s)
      .filter((g) => !isEmoji(g) || images[g] !== undefined)
      .join('');
  return {
    images,
    card:
      card.kind === 'post'
        ? { ...card, title: strip(card.title), blogName: strip(card.blogName) }
        : {
            ...card,
            title: strip(card.title),
            description: card.description === null ? null : strip(card.description),
          },
  };
}

export async function renderPng(bucket: R2Bucket, request: RenderRequest): Promise<Uint8Array> {
  await prepare();
  const fontSet = await loadFonts(bucket);
  const { card, images } = await emojiImages(
    bucket,
    coverCard(request.card, (cp) => fontSet.covered(cp)),
  );
  const palette = PALETTES[request.theme];
  const node =
    card.kind === 'post'
      ? postCard(card, palette, card.emoji ? await loadEmoji(bucket, card.emoji) : null)
      : blogCard(card, palette);
  const svg = await satori(node as unknown as Parameters<typeof satori>[0], {
    width: WIDTH,
    height: HEIGHT,
    fonts: fontSet.fonts,
    graphemeImages: images,
    // Every character was checked against the fonts above: nothing more to load.
    loadAdditionalAsset: async () => [],
  });
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: WIDTH } });
  try {
    const image = resvg.render();
    try {
      return image.asPng();
    } finally {
      image.free();
    }
  } finally {
    resvg.free();
  }
}
