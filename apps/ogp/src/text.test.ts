import { describe, expect, it } from 'vite-plus/test';
import {
  clampText,
  isLatin,
  phrases,
  phraseText,
  replaceUncovered,
  titleMetrics,
  twemojiCode,
  WJ,
} from './text.ts';

describe('phrases', () => {
  it('keeps particles and okurigana with the word before them', () => {
    const parts = phrases('AI エージェントと推敲するときに、人間が最後に確認すべき 5 つのポイント');
    expect(parts.join('')).toBe(
      'AI エージェントと推敲するときに、人間が最後に確認すべき 5 つのポイント',
    );
    // A break never falls right before a particle or punctuation.
    for (const part of parts.slice(1)) expect(part).not.toMatch(/^[をにがはのとで、。]/u);
    expect(parts.some((p) => p.endsWith('に、'))).toBe(true);
  });

  it('splits Latin titles at spaces only', () => {
    expect(phrases('Shipping a Blog')).toEqual(['Shipping ', 'a ', 'Blog']);
  });
});

describe('phraseText', () => {
  it('joins the graphemes of a phrase with WORD JOINER and nothing between phrases', () => {
    const out = phraseText('人間が最後に確認');
    expect(out.replaceAll(WJ, '')).toBe('人間が最後に確認');
    expect(out).toContain(`人${WJ}間`);
  });

  it('leaves Latin titles untouched', () => {
    expect(phraseText('Edge: D1, R2 and a Worker')).toBe('Edge: D1, R2 and a Worker');
  });

  it('never splits an emoji sequence', () => {
    const family = '👨‍👩‍👧';
    const out = phraseText(`家族${family}の記録`);
    expect(out).toContain(family);
  });
});

describe('clampText', () => {
  it('cuts long text with an ellipsis', () => {
    const long = 'あ'.repeat(200);
    const out = clampText(long, 140);
    expect(out).toHaveLength(140); // all BMP: one UTF-16 unit per character
    expect(out.endsWith('…')).toBe(true);
  });

  it('keeps short text and collapses whitespace', () => {
    expect(clampText('  Cloudflare\n Workers  ', 140)).toBe('Cloudflare Workers');
  });
});

describe('titleMetrics', () => {
  it('shrinks the font as the title grows (three tiers)', () => {
    expect(titleMetrics('短いタイトル').fontSize).toBe(74);
    expect(titleMetrics('あ'.repeat(30)).fontSize).toBe(62);
    expect(titleMetrics('あ'.repeat(60)).fontSize).toBe(54);
  });

  it('sets Latin titles in the condensed face, larger and tighter', () => {
    const m = titleMetrics('Shipping a Markdown Blog to the Edge: D1, R2 and a Single Worker');
    expect(m.latin).toBe(true);
    expect(m.fontSize).toBe(Math.round(62 * 1.18));
    expect(m.lineHeight).toBeLessThan(titleMetrics('日本語').lineHeight);
    expect(isLatin('日本語 title')).toBe(false);
  });
});

describe('replaceUncovered', () => {
  const ascii = (cp: number) => cp < 0x80 || cp === 0x3042;
  it('replaces characters no font has with geta and keeps emoji', () => {
    expect(replaceUncovered('aあ𩸽🤖', ascii)).toBe('aあ〓🤖');
  });
});

describe('twemojiCode', () => {
  it('drops FE0F except in ZWJ sequences', () => {
    expect(twemojiCode('⛅')).toBe('26c5');
    expect(twemojiCode('☀️')).toBe('2600');
    expect(twemojiCode('🤖')).toBe('1f916');
    expect(twemojiCode('👨‍💻')).toBe('1f468-200d-1f4bb');
  });
});
