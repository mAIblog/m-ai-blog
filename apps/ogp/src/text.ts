// Title text handling for the OGP card: phrase-aware line breaking, sizing and clamping.

/** WORD JOINER: glues the characters of a phrase so the line breaker only breaks between phrases. */
export const WJ = '\u{2060}';

/** Longer titles are cut before layout: three lines never show more, and it bounds CPU time. */
export const MAX_TITLE_CHARS = 140;

const graphemes = (text: string): string[] =>
  Array.from(new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(text), (s) => s.segment);

/** Printable ASCII only: the title is set in Barlow Condensed. */
export const isLatin = (text: string): boolean => /^[\x20-\x7e]*$/.test(text);

const KANA_OR_PUNCT_TAIL = /^[\u{3041}-\u{309f}\u{30fc}、。,.，．・）」』】〉》…!?！？]+$/u;
const SINGLE_KANJI = /^[\u{4e00}-\u{9fff}]$/u;
const HIRAGANA = /^[\u{3041}-\u{309f}]+$/u;

/**
 * Groups Intl.Segmenter words into phrases (BudouX-like): particles, okurigana, punctuation and
 * single kanji stick to the word before them; a number keeps its counter. Returns the phrases.
 */
export function phrases(text: string): string[] {
  if (isLatin(text)) return text.split(/(?<=\s)/u);
  const words = Array.from(
    new Intl.Segmenter('ja', { granularity: 'word' }).segment(text),
    (s) => s.segment,
  );
  const out: string[] = [];
  for (const word of words) {
    const prev = out.at(-1);
    const attach =
      prev !== undefined &&
      (/\d\s*$/u.test(prev) ||
        (!/[、。]$/u.test(prev) &&
          !/^\s+$/u.test(word) &&
          !/\s$/u.test(prev) &&
          (KANA_OR_PUNCT_TAIL.test(word) || SINGLE_KANJI.test(word) || HIRAGANA.test(prev))));
    if (attach) out[out.length - 1] += word;
    else out.push(word);
  }
  return out;
}

/**
 * The title as given to satori: inside each phrase the graphemes are joined with WORD JOINER, so
 * Japanese wraps at phrase boundaries instead of between any two characters. Emoji sequences
 * (ZWJ, variation selectors) stay intact because the joiner goes between graphemes only.
 */
export function phraseText(text: string): string {
  if (isLatin(text)) return text;
  return phrases(text)
    .map((p) => graphemes(p).join(WJ))
    .join('');
}

/** Trims, collapses whitespace and cuts to max graphemes with an ellipsis. */
export function clampText(text: string, max: number): string {
  const clean = text.replace(/\s+/gu, ' ').trim();
  const parts = graphemes(clean);
  if (parts.length <= max) return clean;
  return (
    parts
      .slice(0, max - 1)
      .join('')
      .trimEnd() + '…'
  );
}

export interface TitleMetrics {
  latin: boolean;
  fontSize: number;
  lineHeight: number;
}

/**
 * Font size by visual length: Latin (Barlow Condensed, narrow) counts about half a CJK character.
 * sizes: [short, medium, long] for Japanese; Latin titles are set 18% larger.
 */
export function titleMetrics(
  title: string,
  sizes: readonly [number, number, number] = [74, 62, 54],
): TitleMetrics {
  const latin = isLatin(title);
  const length = graphemes(title).length * (latin ? 0.55 : 1);
  const base = length <= 24 ? sizes[0] : length <= 40 ? sizes[1] : sizes[2];
  return latin
    ? { latin, fontSize: Math.round(base * 1.18), lineHeight: 1.08 }
    : { latin, fontSize: base, lineHeight: 1.38 };
}

/** The emoji graphemes of a string (pictographs, flags, keycaps). */
export const isEmoji = (grapheme: string): boolean =>
  /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u{20e3}/u.test(grapheme);

const isGlyphless = (cp: number): boolean =>
  cp === 0x200d || cp === 0x2060 || (cp >= 0xfe00 && cp <= 0xfe0f);

/**
 * Replaces graphemes that no loaded font can draw with 〓 (geta, the customary mark for a missing
 * character in Japanese typesetting) so the image never shows tofu boxes. Emoji are kept: they
 * are drawn as Twemoji images.
 */
export function replaceUncovered(text: string, covered: (codePoint: number) => boolean): string {
  return graphemes(text)
    .map((g) => {
      if (isEmoji(g)) return g;
      for (const ch of g) {
        const cp = ch.codePointAt(0) ?? 0;
        if (!isGlyphless(cp) && !covered(cp)) return '〓';
      }
      return g;
    })
    .join('');
}

/** Twemoji file name of an emoji: code points in hex joined by '-', FE0F dropped unless ZWJ. */
export function twemojiCode(emoji: string): string {
  const cps = Array.from(emoji, (c) => c.codePointAt(0) ?? 0);
  return (cps.includes(0x200d) ? cps : cps.filter((c) => c !== 0xfe0f))
    .map((c) => c.toString(16))
    .join('-');
}
