import { describe, expect, it } from 'vite-plus/test';
import { renderMarkdown } from './render.ts';
import { MAX_RENDERED_FENCES, MAX_RENDERED_SOURCE, replaceFenceBlocks } from './plugins/fences.ts';
import { sanitizeFenceHtml } from './sanitize.ts';
import type { FenceRenderer } from './types.ts';

const box: FenceRenderer = {
  langs: ['box'],
  async render(code, ctx) {
    if (code.includes('fail')) throw new Error('broken');
    if (code.includes('skip')) return null;
    if (code.includes('warn')) ctx.warn('careful');
    return `<figure class="box"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text x="1" y="5">${code.trim()}</text></svg></figure>`;
  },
};

describe('fence renderers', () => {
  it('replaces matching fences with the rendered HTML', async () => {
    const out = await renderMarkdown('before\n\n```box\nhello\n```\n\nafter', { fences: [box] });
    expect(out.html).toContain('<figure class="box"><svg');
    expect(out.html).toContain('>hello</text>');
    expect(out.html).not.toContain('code-block');
    expect(out.html).not.toContain('mai-fence-slot');
    expect(out.html).toMatch(
      /<p>before<\/p>[\s\S]*<!--mai-fence-->[\s\S]*<!--\/mai-fence-->[\s\S]*<p>after<\/p>/,
    );
  });

  it('matches the language case-insensitively and leaves other fences alone', async () => {
    const out = await renderMarkdown('```BOX\na\n```\n\n```js\nb\n```', { fences: [box] });
    expect(out.html).toContain('<figure class="box">');
    expect(out.html).toContain('class="language-js"');
  });

  it('keeps the code block when the renderer declines or fails', async () => {
    const skipped = await renderMarkdown('```box\nskip\n```', { fences: [box] });
    expect(skipped.html).toContain('code-block');
    const failed = await renderMarkdown('```box\nfail\n```', { fences: [box] });
    expect(failed.html).toContain('code-block');
    expect(failed.warnings).toEqual([
      expect.objectContaining({
        code: 'fence-render',
        line: 1,
        message: expect.stringContaining('broken'),
      }),
    ]);
  });

  it('passes renderer warnings through with the fence line', async () => {
    const out = await renderMarkdown('text\n\n```box\nwarn\n```', { fences: [box] });
    expect(out.warnings).toEqual([{ code: 'fence-render', message: 'careful', line: 3 }]);
  });

  it('renders at most a budget of fences per document', async () => {
    const many = Array.from(
      { length: MAX_RENDERED_FENCES + 2 },
      (_, i) => `\`\`\`box\nn${i}\n\`\`\``,
    ).join('\n\n');
    const out = await renderMarkdown(many, { fences: [box] });
    expect(out.html.match(/<figure class="box">/g)).toHaveLength(MAX_RENDERED_FENCES);
    expect(out.warnings.filter((w) => w.code === 'fence-render')).toHaveLength(2);

    const big = 'x'.repeat(MAX_RENDERED_SOURCE / 2 + 1);
    const twoBig = await renderMarkdown(`\`\`\`box\n${big}\n\`\`\`\n\n\`\`\`box\n${big}\n\`\`\``, {
      fences: [box],
    });
    expect(twoBig.html.match(/<figure class="box">/g)).toHaveLength(1);
  });

  it('does not let authors forge a slot', async () => {
    const out = await renderMarkdown('<div class="mai-fence-slot-x"></div>', { fences: [box] });
    expect(out.html).not.toContain('<div class="mai-fence-slot');
  });

  it('replaces rendered blocks for consumers that cannot show them', async () => {
    const out = await renderMarkdown('```box\nhi\n```\n\nend', { fences: [box] });
    const replaced = replaceFenceBlocks(out.html, '<p>(diagram)</p>');
    expect(replaced).toContain('<p>(diagram)</p>');
    expect(replaced).not.toContain('<svg');
    expect(replaced).toContain('<p>end</p>');
  });
});

describe('sanitizeFenceHtml', () => {
  it('keeps drawing elements and local marker references', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><defs><marker id="m1" viewBox="0 0 4 4" refX="2" refY="2" orient="auto"><path d="M0 0L4 2" fill="#000"/></marker></defs>' +
      '<polyline points="0,0 5,5" stroke="#2563eb" marker-end="url(#m1)"/><text x="1" y="2" font-family="sans-serif">IN 1</text></svg>';
    const out = sanitizeFenceHtml(svg);
    expect(out).toContain('marker-end="url(#m1)"');
    expect(out).toContain('<marker id="m1"');
    expect(out).toContain('>IN 1</text>');
    expect(out).toContain('points="0,0 5,5"');
  });

  it('removes scripts, styles, event handlers, links and external references', () => {
    const out = sanitizeFenceHtml(
      '<svg onload="alert(1)"><script>alert(2)</script><style>body{display:none}</style>' +
        '<foreignObject><div>x</div></foreignObject><a href="javascript:alert(3)"><text>t</text></a>' +
        '<image href="https://evil.example/x.png"/><rect fill="url(https://evil.example/p)" width="1" height="1" style="color:red"/>' +
        '<use href="#a"/><path d="M0 0" stroke="javascript:alert(4)"/></svg>',
    );
    expect(out).not.toMatch(
      /onload|alert|<script|<style|display:none|foreignobject|<a |<image|evil|<use|style=/i,
    );
    expect(out).toContain('<text>t</text>');
  });
});
