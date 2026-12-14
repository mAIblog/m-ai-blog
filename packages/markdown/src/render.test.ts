import { describe, expect, it } from 'vite-plus/test';
import type { MarkdownIt } from 'markdown-it';
import { renderMarkdown } from './index.ts';

const html = async (md: string, opts?: Parameters<typeof renderMarkdown>[1]) =>
  (await renderMarkdown(md, opts)).html;

describe('basics', () => {
  it('returns empty output for empty input', async () => {
    const r = await renderMarkdown('');
    expect(r).toEqual({ html: '', toc: [], excerpt: '', warnings: [] });
  });

  it('treats single newlines as line breaks (breaks: true)', async () => {
    expect(await html('a\nb')).toBe('<p>a<br>\nb</p>\n');
  });

  it('allows a literal <br> but escapes other raw HTML', async () => {
    const out = await html('a<br>b <b>bold</b>');
    expect(out).toContain('a<br>');
    expect(out).toContain('&lt;b&gt;bold&lt;/b&gt;');
    expect(out).not.toContain('<b>');
  });
});

describe('headings and toc', () => {
  it('adds Zenn style ids and aria-hidden anchor links', async () => {
    const out = await html('## Hello World');
    expect(out).toBe(
      '<h2 id="hello-world"><a class="header-anchor-link" href="#hello-world" aria-hidden="true"></a> Hello World</h2>\n',
    );
  });

  it('percent-encodes non-ASCII ids and de-duplicates them', async () => {
    const r = await renderMarkdown('# 見出し\n\n# 見出し');
    expect(r.toc.map((t) => t.id)).toEqual([
      '%E8%A6%8B%E5%87%BA%E3%81%97',
      '%E8%A6%8B%E5%87%BA%E3%81%97-1',
    ]);
  });

  it('collects h1-h3 by default with plain text', async () => {
    const r = await renderMarkdown('# A\n## B `code`\n### C\n#### D');
    expect(r.toc).toEqual([
      { level: 1, id: 'a', text: 'A' },
      { level: 2, id: 'b-code', text: 'B code' },
      { level: 3, id: 'c', text: 'C' },
    ]);
  });

  it('honours tocMaxLevel and ignores headings nested in containers', async () => {
    const r = await renderMarkdown('# A\n## B\n\n:::message\n## inside\n:::', { tocMaxLevel: 1 });
    expect(r.toc.map((t) => t.text)).toEqual(['A']);
    const r2 = await renderMarkdown(':::message\n## inside\n:::');
    expect(r2.toc).toEqual([]);
  });
});

describe('containers', () => {
  it('renders :::message and :::message alert', async () => {
    expect(await html(':::message\nhi\n:::')).toBe(
      '<aside class="msg message"><span class="msg-symbol">!</span><div class="msg-content"><p>hi</p>\n</div></aside>\n',
    );
    expect(await html(':::message alert\nhi\n:::')).toContain('<aside class="msg alert">');
  });

  it('renders :::details with an escaped title', async () => {
    const out = await html(':::details <b>Title</b> & more\nbody\n:::');
    expect(out).toContain(
      '<details><summary>&lt;b&gt;Title&lt;/b&gt; &amp; more</summary><div class="details-content"><p>body</p>',
    );
  });

  it('nests containers with longer fences', async () => {
    const out = await html('::::details outer\n:::message\ninner\n:::\n::::');
    expect(out).toMatch(
      /^<details><summary>outer<\/summary><div class="details-content"><aside class="msg message">.*<p>inner<\/p>\n<\/div><\/aside>\n<\/div><\/details>\n$/s,
    );
  });

  it('does not treat unknown container names as containers', async () => {
    expect(await html(':::warning\nx\n:::')).toContain('<p>:::warning');
  });
});

describe('code blocks', () => {
  it('escapes code and wraps lines', async () => {
    const out = await html('```js\nconst a = "<script>";\n```');
    expect(out).toBe(
      '<div class="code-block-container"><pre class="code-block"><code class="language-js"><span class="line">const a = &quot;&lt;script&gt;&quot;;</span></code></pre></div>\n',
    );
  });

  it('shows the file name from "lang:path"', async () => {
    const out = await html('```ts:src/<x>.ts\nlet a\n```');
    expect(out).toContain(
      '<div class="code-block-filename-container"><span class="code-block-filename">src/&lt;x&gt;.ts</span></div>',
    );
    expect(out).toContain('class="language-ts"');
  });

  it('marks diff lines and keeps the prefix in its own span', async () => {
    const out = await html('```diff js:a.js\n-old\n+new\n same\n```');
    expect(out).toContain('<pre class="code-block has-diff"><code class="language-js">');
    expect(out).toContain(
      '<span class="line diff remove"><span class="diff-prefix">-</span>old</span>',
    );
    expect(out).toContain(
      '<span class="line diff add"><span class="diff-prefix">+</span>new</span>',
    );
    expect(out).toContain('<span class="line"><span class="diff-prefix"> </span>same</span>');
  });

  it('supports plain "diff" and "lang diff" forms', async () => {
    expect(await html('```diff\n+a\n```')).toContain('<span class="line diff add">');
    expect(await html('```js diff\n+a\n```')).toContain('class="language-js"');
  });

  it('does not report unsupported languages without a highlighter', async () => {
    const r = await renderMarkdown('```brainfuck\n+++\n```');
    expect(r.warnings).toEqual([]);
  });
});

describe('math', () => {
  it('renders inline math with KaTeX (HTML + MathML)', async () => {
    const out = await html('a $x^2$ b');
    expect(out).toContain('<span class="math math-inline"><span class="katex">');
    expect(out).toContain('<annotation encoding="application/x-tex">x^2</annotation>');
    expect(out).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML">');
  });

  it('renders display math blocks and keeps KaTeX inline styles', async () => {
    const out = await html('$$\n\\frac{1}{2}\n$$');
    expect(out).toMatch(/^<div class="math math-display"><span class="katex-display">/);
    expect(out).toMatch(/style="height:[\d.]+em/);
  });

  it('renders equation numbers', async () => {
    const out = await html('$$\nE=mc^2\n$$ (1)');
    expect(out).toContain('<div class="math math-display math-eqno">');
    expect(out).toContain('<span class="math-eqno-label">(1)</span>');
  });

  it('does not treat prices or escaped dollars as math', async () => {
    for (const src of ['It costs $5 and $10.', 'Escaped \\$x$ here', 'a $ b $ c', '1$x$2']) {
      expect(await html(src), src).not.toContain('katex');
    }
  });

  it('reports invalid TeX with its source line and shows the source', async () => {
    const r = await renderMarkdown('ok\n\nbad $\\frac{1}$ here');
    expect(r.html).toContain('<code class="math-error"');
    expect(r.html).toContain('\\frac{1}</code>');
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatchObject({ code: 'math-error', line: 3 });
  });

  it('does not allow KaTeX to emit links or raw HTML', async () => {
    const out = await html('$\\href{javascript:alert(1)}{x}$ $\\htmlClass{evil}{x}$');
    expect(out).not.toContain('<a ');
    expect(out).not.toMatch(/class="[^"]*evil/);
    expect(out).toContain(
      '<annotation encoding="application/x-tex">\\href{javascript:alert(1)}{x}</annotation>',
    );
  });
});

describe('footnotes', () => {
  it('renders references and a footnote section', async () => {
    const out = await html('text[^1]\n\n[^1]: note');
    expect(out).toContain('<sup class="footnote-ref"><a href="#fn1" id="fnref1">[1]</a></sup>');
    expect(out).toContain('<section class="footnotes">\n<span class="footnotes-title">脚注</span>');
    expect(out).toContain(
      '<li id="fn1" class="footnote-item"><p>note <a href="#fnref1" class="footnote-backref">',
    );
  });

  it('prefixes ids with docId', async () => {
    const out = await html('text[^1]\n\n[^1]: note', { docId: 'p1' });
    expect(out).toContain('href="#fn-p1-1"');
    expect(out).toContain('id="fn-p1-1"');
  });
});

describe('task lists', () => {
  it('renders read-only checkboxes', async () => {
    const out = await html('- [ ] todo\n- [x] done\n- plain');
    expect(out).toContain('<ul class="contains-task-list">');
    expect(out).toContain(
      '<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled> todo</li>',
    );
    expect(out).toContain(
      '<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled checked> done</li>',
    );
    expect(out).toContain('<li>plain</li>');
  });

  it('ignores brackets that are not at the start of an item', async () => {
    const out = await html('- see [ ] here\n\n[ ] not a list');
    expect(out).not.toContain('checkbox');
  });
});

describe('images', () => {
  it('adds lazy loading and the md-img class', async () => {
    expect(await html('![alt](https://e.com/a.png)')).toBe(
      '<p><img src="https://e.com/a.png" alt="alt" class="md-img" loading="lazy"></p>\n',
    );
  });

  it('parses Zenn size syntax', async () => {
    expect(await html('![](https://e.com/a.png =250x)')).toContain('width="250"');
    const both = await html('![a](https://e.com/a.png "title" =250x100)');
    expect(both).toContain('title="title"');
    expect(both).toContain('width="250"');
    expect(both).toContain('height="100"');
    const h = await html('![](https://e.com/a.png =x80)');
    expect(h).toContain('height="80"');
    expect(h).not.toContain('width=');
  });

  it('requires a space before the size', async () => {
    expect(await html('![](https://e.com/a.png=250x)')).not.toContain('width=');
  });
});

describe('links', () => {
  it('opens external links in a new tab with rel=nofollow', async () => {
    expect(await html('[x](https://example.com)')).toBe(
      '<p><a href="https://example.com" target="_blank" rel="nofollow noopener noreferrer">x</a></p>\n',
    );
  });

  it('leaves relative and internal links alone', async () => {
    expect(await html('[x](/posts/1)')).toBe('<p><a href="/posts/1">x</a></p>\n');
    const out = await html('[x](https://blog.example.com/a)', {
      internalOrigins: ['https://blog.example.com/'],
    });
    expect(out).toBe('<p><a href="https://blog.example.com/a">x</a></p>\n');
  });

  it('never outputs javascript: URLs', async () => {
    const out = await html(
      '[x](javascript:alert(1)) <javascript:alert(1)> ![i](javascript:alert(1))',
    );
    expect(out).not.toMatch(/(href|src)="\s*javascript:/i);
    expect(out).toContain('[x](javascript:alert(1))');
  });
});

describe('embeds', () => {
  it('turns @[card](url) into a link card placeholder', async () => {
    expect(await html('@[card](https://example.com/a?b=1&c=2)')).toBe(
      '<p><span class="embed-block embed-card" data-embed-type="card" data-url="https://example.com/a?b=1&amp;c=2"><a href="https://example.com/a?b=1&amp;c=2" class="embed-card-link" target="_blank" rel="nofollow noopener noreferrer">https://example.com/a?b=1&amp;c=2</a></span></p>\n',
    );
  });

  it('turns a bare URL on its own line into a card', async () => {
    const out = await html('before\nhttps://example.com/x\nafter');
    expect(out).toContain('data-url="https://example.com/x"');
    expect(out).not.toMatch(/<br>\s*<span class="embed-block/);
  });

  it('keeps URLs inside sentences, lists and messages as plain links', async () => {
    for (const src of [
      'see https://example.com/x now',
      '- https://example.com/x',
      ':::message\nhttps://example.com/x\n:::',
      '> https://example.com/x',
    ]) {
      const out = await html(src);
      expect(out, src).not.toContain('embed-card');
      expect(out, src).toContain('<a href="https://example.com/x"');
    }
  });

  it('converts bare URLs inside details blocks', async () => {
    expect(await html(':::details t\nhttps://example.com/x\n:::')).toContain('embed-card');
  });

  it('turns YouTube ids and URLs into nocookie players', async () => {
    const byId = await html('@[youtube](dQw4w9WgXcQ)');
    expect(byId).toContain('<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
    expect(byId).toContain('allowfullscreen');
    const byUrl = await html('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s');
    expect(byUrl).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90"');
    expect(await html('https://youtu.be/dQw4w9WgXcQ')).toContain('embed/dQw4w9WgXcQ"');
  });

  it('warns about invalid embeds with line numbers', async () => {
    const r = await renderMarkdown('x\n\n@[youtube](not valid!)\n\n@[card](ftp://x)');
    expect(r.html).not.toContain('iframe');
    expect(r.warnings).toEqual([
      expect.objectContaining({ code: 'embed-invalid', line: 3 }),
      expect.objectContaining({ code: 'embed-invalid', line: 5 }),
    ]);
  });

  it('falls back to a link for other Zenn embeds', async () => {
    const r = await renderMarkdown('@[tweet](https://x.com/a/status/1)');
    expect(r.html).toContain('data-embed-type="tweet"');
    expect(r.html).toContain('<a href="https://x.com/a/status/1"');
    expect(r.warnings).toEqual([expect.objectContaining({ code: 'embed-unsupported', line: 1 })]);
  });

  it('leaves unknown @[name](...) as text', async () => {
    expect(await html('@[foo](bar)')).toBe('<p>@<a href="bar">foo</a></p>\n');
  });
});

describe('frontmatter', () => {
  it('strips a leading frontmatter block and offsets warning lines', async () => {
    const r = await renderMarkdown('---\ntitle: x\n---\n\n@[card](nope)');
    expect(r.html).not.toContain('title');
    expect(r.warnings[0]?.line).toBe(5);
  });

  it('keeps it when asked', async () => {
    const out = await html('---\ntitle: x\n---\ntext', { frontmatter: 'keep' });
    expect(out).toContain('<hr>');
  });
});

describe('excerpt', () => {
  it('uses paragraph text only and truncates by code points', async () => {
    const r = await renderMarkdown(
      '# Title\n\n**本文**の`code`です。\n\n```\nignored\n```\n\n- list\n\n次の段落',
      {
        excerptLength: 12,
      },
    );
    expect(r.excerpt).toBe('本文のcodeです。 次…');
  });

  it('skips footnotes and returns full text when short', async () => {
    const r = await renderMarkdown('short[^1]\n\n[^1]: footnote text');
    expect(r.excerpt).toBe('short');
  });
});

describe('full document', () => {
  const doc = [
    '---',
    'title: t',
    '---',
    '# Title',
    '',
    'Inline $\\sqrt{x}$, $\\overrightarrow{AB}$, $\\color{red}{y}$ and $$\\boxed{z}$$ here[^n].',
    '',
    '$$',
    '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix} \\widehat{abc} \\xrightarrow{f}',
    '$$',
    '',
    ':::message alert',
    '**warn** with [link](https://example.com)',
    ':::',
    '',
    '::::details more',
    ':::message',
    'nested',
    ':::',
    '::::',
    '',
    '```diff ts:a.ts',
    '-a',
    '+b',
    '```',
    '',
    '- [x] done',
    '',
    '| a | b |',
    '|:-:|--:|',
    '| 1<br>2 | ~~3~~ |',
    '',
    '![img](/a.png =120x)',
    '',
    'https://example.com/card',
    '',
    '@[youtube](https://youtu.be/dQw4w9WgXcQ?t=10)',
    '',
    '> quote',
    '',
    '[^n]: note',
  ].join('\n');

  it('renders every supported syntax without the sanitizer removing anything', async () => {
    const r = await renderMarkdown(doc);
    expect(r.warnings).toEqual([]);
    for (const fragment of [
      '<svg',
      '<path d=',
      'style="color:red"',
      'class="katex-display"',
      '<aside class="msg alert">',
      '<details><summary>more</summary>',
      '<span class="line diff add">',
      '<input type="checkbox"',
      '<th style="text-align:center">',
      '<s>3</s>',
      'width="120"',
      'data-url="https://example.com/card"',
      'embed/dQw4w9WgXcQ?start=10',
      '<blockquote>',
      'class="footnotes"',
    ]) {
      expect(r.html, fragment).toContain(fragment);
    }
    expect(r.toc).toEqual([{ level: 1, id: 'title', text: 'Title' }]);
  });
});

describe('escaping', () => {
  it('escapes user text in attributes and content', async () => {
    const out = await html(
      '![a" onerror="x](/i.png "t\\" onload=\\"y") [l](/p "q\\" x=\\"y")\n\n```js:a"><img src=x onerror=alert(1)>\n1\n```',
    );
    expect(out).toContain('alt="a&quot; onerror=&quot;x" title="t&quot; onload=&quot;y"');
    expect(out).toContain('<a href="/p" title="q&quot; x=&quot;y">');
    expect(out).not.toMatch(/\s(onerror|onload|x)="/);
    expect(out).toContain(
      '<span class="code-block-filename">a&quot;&gt;&lt;img src=x onerror=alert(1)&gt;</span>',
    );
  });
});

describe('plugins and sanitizing', () => {
  it('applies extra markdown-it plugins', async () => {
    const asEm = (md: MarkdownIt) => {
      md.renderer.rules.strong_open = () => '<em>';
      md.renderer.rules.strong_close = () => '</em>';
    };
    const out = await html('**hi**', { plugins: [asEm] });
    expect(out).toBe('<p><em>hi</em></p>\n');
    expect(await html('**hi**')).toBe('<p><strong>hi</strong></p>\n');
  });

  it('sanitizes plugin output and reports it', async () => {
    const evil = (md: MarkdownIt) => {
      md.renderer.rules.text = (tokens, idx) =>
        `<img src=x onerror="alert(1)"><script>alert(1)</script><mark>${tokens[idx]!.content}</mark>`;
    };
    const r = await renderMarkdown('hi', { plugins: [evil] });
    expect(r.html).toBe('<p><img src="x">hi</p>\n');
    expect(r.warnings).toEqual([expect.objectContaining({ code: 'html-sanitized' })]);
    expect(r.warnings[0]?.message).toContain('<mark>');
    expect(r.warnings[0]?.message).toContain('img[onerror]');
  });

  it('lets callers extend the allow list', async () => {
    const mark = (md: MarkdownIt) => {
      md.renderer.rules.text = (tokens, idx) => `<mark class="hl">${tokens[idx]!.content}</mark>`;
    };
    const r = await renderMarkdown('hi', {
      plugins: [mark],
      sanitize: { allowList: { mark: ['class'] } },
    });
    expect(r.html).toBe('<p><mark class="hl">hi</mark></p>\n');
    expect(r.warnings).toEqual([]);
  });
});
