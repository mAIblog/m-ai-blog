import { describe, expect, it } from 'vite-plus/test';
import {
  escapeLike,
  htmlToSearchText,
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

  it('cuts a snippet around the first match', () => {
    expect(searchSnippet(`${'a'.repeat(80)} about Waku.`, ['waku'])).toBe(
      `…${'a'.repeat(53)} about Waku.`,
    );
    expect(searchSnippet('abc', ['zzz'])).toBeNull();
  });
});

describe('htmlToSearchText', () => {
  it('keeps only the text a page shows', () => {
    expect(
      htmlToSearchText(
        '<h1 id="x">Title</h1><!-- note --><p title="attr">A &amp; B &lt;tag&gt; &#x1F600;</p>' +
          '<script>s()</script><style>.c{}</style><pre><code>const x = 1;</code></pre>' +
          '<math><mi>x</mi><annotation encoding="application/x-tex">\\secret</annotation></math>',
      ),
    ).toBe('Title A & B <tag> 😀 const x = 1; x');
  });

  it('drops an unterminated comment and a cut-off tag', () => {
    expect(htmlToSearchText('ok <!-- never closed')).toBe('ok');
    expect(htmlToSearchText('ok <span title="x')).toBe('ok');
  });
});
