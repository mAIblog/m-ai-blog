import { describe, expect, it } from 'vite-plus/test';
import { sanitizeHtml, sanitizeStyle } from './sanitize.ts';

const clean = (html: string) => sanitizeHtml(html).html;

describe('sanitizeHtml', () => {
  it('removes scripts with their content and event handlers', () => {
    const r = sanitizeHtml('<p onclick="x()">a<script>alert(1)</script><style>p{}</style></p>');
    expect(r.html).toBe('<p>a</p>');
    expect(r.removedTags).toEqual(['script', 'style']);
    expect(r.removedAttrs).toEqual(['p[onclick]']);
  });

  it('drops unknown tags but keeps their text', () => {
    expect(clean('<form><b>x</b></form>')).toBe('x');
  });

  it('strips HTML comments', () => {
    expect(clean('a<!-- hidden -->b')).toBe('ab');
  });

  it('neutralises dangerous URLs', () => {
    expect(clean('<a href="javascript:alert(1)">x</a>')).not.toContain('javascript');
    expect(clean('<a href="JaVaScRiPt:alert(1)">x</a>')).not.toMatch(/javascript/i);
    expect(clean('<img src="data:text/html,<x>">')).not.toContain('data:text');
    expect(clean('<a href="java&#x09;script:alert(1)">x</a>')).not.toMatch(/href="[^"]+"/);
    expect(clean('<a href="https://ok.example/">x</a>')).toBe(
      '<a href="https://ok.example/">x</a>',
    );
    expect(clean('<a href="posts/1?a=b:c">x</a>')).toBe('<a href="posts/1?a=b:c">x</a>');
    expect(clean('<a href="mailto:a@example.com">x</a>')).toBe(
      '<a href="mailto:a@example.com">x</a>',
    );
    expect(clean('<img src="data:image/png;base64,AAAA">')).toBe(
      '<img src="data:image/png;base64,AAAA">',
    );
    expect(clean('<a href="data:image/png;base64,AAAA">x</a>')).toBe('<a href>x</a>');
    expect(clean('<img src="data:image/svg+xml;base64,AAAA">')).toBe('<img src>');
  });

  it('only allows YouTube nocookie iframes by default', () => {
    expect(
      clean('<iframe src="https://www.youtube-nocookie.com/embed/abcdefghijk"></iframe>'),
    ).toContain('src="https://www.youtube-nocookie.com/embed/abcdefghijk"');
    const evil = sanitizeHtml('<iframe src="https://evil.example/"></iframe>');
    expect(evil.html).toBe('<iframe></iframe>');
    expect(evil.removedAttrs).toEqual(['iframe[src]']);
    expect(
      sanitizeHtml('<iframe src="https://embed.example/x"></iframe>', {
        iframeSrcPatterns: [/^https:\/\/embed\.example\//],
      }).html,
    ).toContain('src="https://embed.example/x"');
  });

  it('only allows checkbox inputs and _blank targets', () => {
    expect(clean('<input type="text" value="x">')).toBe('<input>');
    expect(clean('<input type="checkbox" disabled checked>')).toBe(
      '<input type="checkbox" disabled checked>',
    );
    expect(clean('<a href="/" target="_top">x</a>')).toBe('<a href="/">x</a>');
  });

  it('keeps only allowed data attributes', () => {
    expect(clean('<span data-url="https://e.com" data-embed-type="card" data-x="1">x</span>')).toBe(
      '<span data-url="https://e.com" data-embed-type="card">x</span>',
    );
  });

  it('keeps KaTeX SVG and MathML', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="400em" height="1em" viewBox="0 0 400000 1080" preserveAspectRatio="xMinYMin slice"><path d="M0 0h1"></path></svg>';
    const out = clean(svg);
    expect(out).toContain('<path d="M0 0h1"></path>');
    expect(out.toLowerCase()).toContain('viewbox="0 0 400000 1080"');
    expect(clean('<math display="block"><mi mathvariant="normal">x</mi></math>')).toBe(
      '<math display="block"><mi mathvariant="normal">x</mi></math>',
    );
  });
});

describe('sanitizeStyle', () => {
  it('keeps layout properties used by KaTeX and table alignment', () => {
    expect(sanitizeStyle('height:0.8em;vertical-align:-0.25em; margin-right: 0.05em')).toBe(
      'height:0.8em;vertical-align:-0.25em;margin-right:0.05em',
    );
    expect(sanitizeStyle('text-align:right')).toBe('text-align:right');
  });

  it('keeps Shiki color variables only with plain values', () => {
    expect(sanitizeStyle('--shiki-light:#D73A49;--shiki-dark:#F47067')).toBe(
      '--shiki-light:#D73A49;--shiki-dark:#F47067',
    );
    expect(sanitizeStyle('--shiki-dark:url(x);--other:1')).toBe('');
  });

  it('drops unknown properties and unsafe values', () => {
    expect(sanitizeStyle('background:url(javascript:alert(1));color:red')).toBe('color:red');
    expect(sanitizeStyle('background-color:url(x)')).toBe('');
    expect(sanitizeStyle('width:expression(alert(1))')).toBe('');
    expect(sanitizeStyle('position:fixed;top:0')).toBe('top:0');
    expect(sanitizeStyle('position:relative')).toBe('position:relative');
  });

  it('is applied to style attributes', () => {
    expect(clean('<span style="color:red;position:fixed">x</span>')).toBe(
      '<span style="color:red">x</span>',
    );
  });
});
