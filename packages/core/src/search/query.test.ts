import { describe, expect, it } from 'vite-plus/test';
import {
  escapeLike,
  normalizeTopic,
  parseSearchQuery,
  searchSnippet,
  topicsFromFrontmatter,
} from './query.ts';

describe('parseSearchQuery', () => {
  it('splits on any whitespace (including the ideographic space) and drops duplicate words', () => {
    expect(parseSearchQuery(' Waku　workers  waku ')).toEqual({
      ok: true,
      text: 'Waku workers waku',
      terms: ['Waku', 'workers'],
    });
  });

  it('counts the length in characters', () => {
    expect(parseSearchQuery('😀'.repeat(100)).ok).toBe(true);
    expect(parseSearchQuery('😀'.repeat(101))).toEqual({ ok: false, reason: 'too_long' });
    expect(parseSearchQuery(null)).toEqual({ ok: false, reason: 'empty' });
  });
});

describe('normalizeTopic', () => {
  it('trims spaces and lowercases ASCII only, like SQLite lower(trim())', () => {
    expect(normalizeTopic(' TypeScript ')).toBe('typescript');
    expect(normalizeTopic('ＡＢＣ')).toBe('ＡＢＣ');
    expect(normalizeTopic('Ä')).toBe('Ä');
    expect(normalizeTopic('')).toBeNull();
    expect(normalizeTopic('a'.repeat(65))).toBeNull();
    expect(normalizeTopic(1)).toBeNull();
  });

  it('reads topics from frontmatter', () => {
    expect(topicsFromFrontmatter({ topics: ['A', 'a', 'b'] })).toEqual(['a', 'b']);
    expect(topicsFromFrontmatter({ topics: 'a' })).toEqual([]);
  });
});

describe('helpers', () => {
  it('escapes LIKE wildcards', () => {
    expect(escapeLike('100%_\\')).toBe('100\\%\\_\\\\');
  });

  it('cuts a plain-text snippet around the first match', () => {
    expect(searchSnippet('# Title\n\nSome **bold** text about Waku.', ['waku'])).toBe(
      'Title Some bold text about Waku.',
    );
    expect(searchSnippet('abc', ['zzz'])).toBeNull();
  });
});
