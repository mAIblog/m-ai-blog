import { describe, expect, it } from 'vite-plus/test';
import { extractToc, visibleToc } from './toc.ts';

const heading = (level: number, id: string, text: string) =>
  `<h${level} id="${id}"><a class="header-anchor-link" href="#${id}" aria-hidden="true"></a> ${text}</h${level}>`;

describe('extractToc', () => {
  it('collects h2/h3 with ids and strips markup', () => {
    const html =
      '<h2 id="a" tabindex="-1"><a class="header-anchor-link" aria-hidden="true" href="#a"></a>A &amp; <code>b</code></h2><p>x</p><h3 id="c">C</h3><h4 id="d">D</h4><h2>no id</h2>';
    expect(extractToc(html)).toEqual([
      { level: 2, id: 'a', text: 'A & b' },
      { level: 3, id: 'c', text: 'C' },
    ]);
  });

  it('lists an h1 in the body at the h2 level', () => {
    expect(extractToc(heading(1, 't', 'T') + heading(3, 'u', 'U'))).toEqual([
      { level: 2, id: 't', text: 'T' },
      { level: 3, id: 'u', text: 'U' },
    ]);
  });

  it('keeps the de-duplicated, percent-encoded ids of the renderer', () => {
    const id = '%E8%A6%8B%E5%87%BA%E3%81%97';
    expect(
      extractToc(heading(2, id, '見出し') + heading(2, `${id}-1`, '見出し')).map((t) => t.id),
    ).toEqual([id, `${id}-1`]);
  });
});

describe('visibleToc', () => {
  const two = heading(2, 'a', 'A') + heading(3, 'b', 'B');

  it('shows two or more headings', () => {
    expect(visibleToc(two, true)).toHaveLength(2);
  });

  it('hides a single heading', () => {
    expect(visibleToc(heading(2, 'a', 'A'), true)).toEqual([]);
  });

  it('hides the toc when the frontmatter says toc: false', () => {
    expect(visibleToc(two, false)).toEqual([]);
  });
});
