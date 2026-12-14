import { describe, expect, it } from 'vite-plus/test';
import { rebaseAssetUrls, resolveRelativePath, sanitizeThemeCss } from './css-sanitize.ts';
import { ThemeError } from './errors.ts';

const declared = new Set(['assets/bg.png', 'assets/font.woff2', 'assets/extra.css']);
const opts = {
  resolveAsset(ref: string, from: string) {
    const path = resolveRelativePath(ref, from);
    return path && declared.has(path) ? path : null;
  },
  loadCss: (path: string) =>
    path === 'assets/extra.css' ? '.extra { background: url(bg.png); }' : null,
};
const clean = (css: string) => sanitizeThemeCss(css, opts);

describe('sanitizeThemeCss', () => {
  it('wraps rules in @layer theme and keeps ordinary CSS', () => {
    const { css, warnings } = clean(
      '.post h2 { color: var(--mb-color-heading); margin: 0 0 1rem }',
    );
    expect(css).toBe(
      '@layer theme {\n  .post h2 {\n    color: var(--mb-color-heading);\n    margin: 0 0 1rem;\n  }\n}\n',
    );
    expect(warnings).toEqual([]);
  });

  it('keeps allowed at-rules and nesting', () => {
    const { css } = clean(
      '@media (max-width: 600px) { .a { color: red } } @supports (display:grid) { .b { display:grid } } .c { &:hover { color: blue } } @keyframes fade { from { opacity: 0 } to { opacity: 1 } }',
    );
    expect(css).toContain('@media (max-width: 600px) {');
    expect(css).toContain('@supports (display:grid) {');
    expect(css).toContain('&:hover {');
    expect(css).toContain('@keyframes fade {');
  });

  it('cannot break out of the layer with stray braces', () => {
    const { css } = clean('} } body { color: red } } .x { color: blue }');
    expect(css.startsWith('@layer theme {')).toBe(true);
    const opens = css.split('{').length;
    const closes = css.split('}').length;
    expect(opens).toBe(closes);
    expect(css.trimEnd().endsWith('}')).toBe(true);
  });

  it('drops anything containing "<" (no </style> injection)', () => {
    const { css, warnings } = clean(
      '.a { content: "</style><script>alert(1)</script>"; color: red }',
    );
    expect(css).not.toContain('<');
    expect(css).toContain('color: red');
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('drops escaped "<" too', () => {
    expect(clean('.a { content: "\\3c /style>" }').css).toBe('');
  });

  it('removes expression(), behavior and -moz-binding', () => {
    const { css } = clean(
      '.a { width: expression(alert(1)); behavior: url(x.htc); -moz-binding: url(x.xml#x); color: red }',
    );
    expect(css).not.toMatch(/expression|behavior|binding/);
    expect(css).toContain('color: red');
  });

  it('removes javascript: and escaped variants', () => {
    expect(clean('.a { background: url(javascript:alert(1)) }').css).toBe('');
    expect(clean('.a { background: url("java\\73 cript:alert(1)") }').css).toBe('');
    expect(clean('.a { width: e\\78 pression(alert(1)) }').css).toBe('');
  });

  it('only allows url() pointing at declared assets', () => {
    const { css, warnings } = clean(
      '.a { background: url(assets/bg.png) } .b { background: url(https://evil.example/x.png) } .c { background: url(//evil.example/x) } .d { background: url(data:image/png;base64,AAAA) } .e { background: url("../../etc/passwd") }',
    );
    expect(css).toContain('url("theme-asset:assets/bg.png")');
    expect(css).not.toMatch(/evil|data:|passwd/);
    expect(warnings.filter((w) => w.includes('not a declared asset'))).toHaveLength(4);
  });

  it('rejects escaped url( that would bypass the rewrite', () => {
    expect(clean('.a { background: \\75 rl(https://evil.example/x) }').css).toBe('');
  });

  it('rejects image-set() and other resource functions with bare strings', () => {
    expect(clean('.a { background: image-set("https://evil.example/a.png" 1x) }').css).toBe('');
    expect(clean('.a { background: -webkit-image-set("https://evil/a.png" 1x) }').css).toBe('');
    expect(clean('.a { background: src("https://evil/a.png") }').css).toBe('');
  });

  it('drops external @import and inlines declared CSS assets', () => {
    const { css, warnings } = clean(
      '@import url(https://evil.example/x.css); @import "assets/extra.css" screen; .a { color: red }',
    );
    expect(css).not.toContain('evil');
    expect(css).not.toContain('@import');
    expect(css).toContain('@media screen {');
    expect(css).toContain('.extra {');
    expect(css).toContain('url("theme-asset:assets/bg.png")');
    expect(warnings.some((w) => w.includes('@import'))).toBe(true);
  });

  it('drops disallowed at-rules', () => {
    const { css } = clean(
      '@charset "utf-8"; @namespace svg url(http://www.w3.org/2000/svg); @page { margin: 0 } @font-feature-values Foo { @swash { a: 1 } } .a { color: red }',
    );
    expect(css).not.toMatch(/@charset|@namespace|@page|@font-feature/);
    expect(css).toContain('color: red');
  });

  it('keeps @font-face with declared fonts', () => {
    const { css } = clean(
      '@font-face { font-family: "X"; src: url(assets/font.woff2) format("woff2") }',
    );
    expect(css).toContain('src: url("theme-asset:assets/font.woff2") format("woff2");');
  });

  it('drops segments with unbalanced parentheses or strings', () => {
    const { css } = clean('.a { color: rgb(1,2; } .b { content: "abc } .c { color: red }');
    expect(css).not.toContain('rgb(1,2');
    const opens = css.split('{').length;
    expect(opens).toBe(css.split('}').length);
  });

  it('strips comments but not comment-like text in strings', () => {
    const { css } = clean('/* hi */ .a { content: "/* keep */"; color: red /* x */ }');
    expect(css).toContain('content: "/* keep */";');
    expect(css).not.toContain('hi');
  });

  it('drops top-level declarations and custom-property-looking rules', () => {
    const { css } = clean('color: red; .a { --x: { a: b }; color: blue }');
    expect(css).toContain('color: blue');
    expect(css).not.toContain('--x');
  });

  it('limits input size', () => {
    expect(() => sanitizeThemeCss('a{}'.repeat(10), { maxLength: 5 })).toThrow(ThemeError);
  });

  it('returns empty output for empty input', () => {
    expect(clean('   ').css).toBe('');
  });
});

describe('rebaseAssetUrls', () => {
  it('rewrites theme-asset: urls only', () => {
    const css = '.a{background:url("theme-asset:assets/bg.png")} .b{content:"x"}';
    expect(rebaseAssetUrls(css, (p) => `/media/site/t/${p}`)).toBe(
      '.a{background:url("/media/site/t/assets/bg.png")} .b{content:"x"}',
    );
  });
});

describe('resolveRelativePath', () => {
  it('resolves relative to the referencing file and rejects escapes', () => {
    expect(resolveRelativePath('assets/a.png', 'theme.css')).toBe('assets/a.png');
    expect(resolveRelativePath('./a.png', 'assets/x.css')).toBe('assets/a.png');
    expect(resolveRelativePath('../theme.css', 'assets/x.css')).toBe('theme.css');
    expect(resolveRelativePath('../../x', 'assets/x.css')).toBeNull();
    expect(resolveRelativePath('https://x/y', 'theme.css')).toBeNull();
    expect(resolveRelativePath('/abs.png', 'theme.css')).toBeNull();
    expect(resolveRelativePath('data:x', 'theme.css')).toBeNull();
  });
});
