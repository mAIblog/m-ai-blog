import { describe, expect, it } from 'vite-plus/test';
import {
  applyToolbarAction,
  imageMarkdown,
  insertBlock,
  insertText,
  type TextState,
} from './markdown-actions.ts';

// "|" marks the caret / selection boundaries in these helpers.
const state = (marked: string): TextState => {
  const start = marked.indexOf('|');
  const end = marked.indexOf('|', start + 1);
  if (end === -1) return { value: marked.replace('|', ''), start, end: start };
  return { value: marked.replace(/\|/g, ''), start, end: end - 1 };
};
const show = (s: TextState): string =>
  s.start === s.end
    ? `${s.value.slice(0, s.start)}|${s.value.slice(s.start)}`
    : `${s.value.slice(0, s.start)}|${s.value.slice(s.start, s.end)}|${s.value.slice(s.end)}`;

describe('applyToolbarAction', () => {
  it('wraps the selection in bold and toggles it off again', () => {
    const on = applyToolbarAction(state('a |word| b'), 'bold');
    expect(show(on)).toBe('a **|word|** b');
    expect(show(applyToolbarAction(on, 'bold'))).toBe('a |word| b');
  });

  it('inserts a placeholder when nothing is selected', () => {
    expect(show(applyToolbarAction(state('x|'), 'bold'))).toBe('x**|強調|**');
  });

  it('cycles headings on the current line', () => {
    const h2 = applyToolbarAction(state('first\nti|tle'), 'heading');
    expect(h2.value).toBe('first\n## title');
    const h3 = applyToolbarAction(h2, 'heading');
    expect(h3.value).toBe('first\n### title');
    expect(applyToolbarAction(h3, 'heading').value).toBe('first\ntitle');
  });

  it('builds links and selects the part to fill in', () => {
    expect(show(applyToolbarAction(state('|text|'), 'link'))).toBe('[text](|https://|)');
    expect(show(applyToolbarAction(state('|https://a.example|'), 'link'))).toBe(
      '[|リンク|](https://a.example)',
    );
  });

  it('uses inline code for one line and a fence for several', () => {
    expect(show(applyToolbarAction(state('|x|'), 'code'))).toBe('`|x|`');
    expect(applyToolbarAction(state('|a\nb|'), 'code').value).toBe('```\na\nb\n```\n');
  });

  it('puts containers on their own lines', () => {
    const msg = applyToolbarAction(state('intro|'), 'message');
    expect(show(msg)).toBe('intro\n\n:::message\n|メッセージ|\n:::\n');
    const details = applyToolbarAction(state('|body|'), 'details');
    expect(details.value).toBe(':::details タイトル\nbody\n:::\n');
  });
});

describe('insert helpers', () => {
  it('replaces the selection', () => {
    expect(show(insertText(state('a|b|c'), 'X'))).toBe('aX|c');
  });

  it('separates blocks with blank lines', () => {
    expect(insertBlock(state('a|\nb'), 'B').value).toBe('a\n\nB\n\nb');
    expect(insertBlock(state('a\n\n|'), 'B').value).toBe('a\n\nB\n');
  });

  it('formats image markdown from the file name', () => {
    expect(imageMarkdown('/media/x.png', 'shot [1].png')).toBe('![shot 1](/media/x.png)');
    expect(imageMarkdown('/media/x.png', null)).toBe('![](/media/x.png)');
  });
});
