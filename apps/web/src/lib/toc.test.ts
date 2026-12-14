import { describe, expect, it } from 'vite-plus/test';
import { extractToc } from './toc.ts';

describe('extractToc', () => {
  it('collects h2/h3 with ids and strips markup', () => {
    const html =
      '<h1 id="t">T</h1><h2 id="a" tabindex="-1"><a class="header-anchor-link" aria-hidden="true" href="#a"></a>A &amp; <code>b</code></h2><p>x</p><h3 id="c">C</h3><h4 id="d">D</h4><h2>no id</h2>';
    expect(extractToc(html)).toEqual([
      { level: 2, id: 'a', text: 'A & b' },
      { level: 3, id: 'c', text: 'C' },
    ]);
  });
});
