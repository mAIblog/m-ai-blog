import { describe, expect, it } from 'vite-plus/test';
import { renderMarkdown } from './index.ts';
import {
  createShikiHighlighter,
  getShikiHighlighter,
  resolveLanguage,
  SUPPORTED_LANGUAGES,
} from './shiki.ts';

const highlighter = getShikiHighlighter();

describe('shiki highlighter', () => {
  it('resolves aliases to the bundled fine-grained languages', () => {
    expect(resolveLanguage('ts')).toBe('typescript');
    expect(resolveLanguage('Shell')).toBe('shellscript');
    expect(resolveLanguage('jsx')).toBe('tsx');
    expect(resolveLanguage('ruby')).toBeNull();
    expect(SUPPORTED_LANGUAGES).toEqual(
      expect.arrayContaining([
        'ts',
        'js',
        'tsx',
        'json',
        'bash',
        'html',
        'css',
        'md',
        'diff',
        'yaml',
        'python',
        'go',
        'rust',
        'sql',
      ]),
    );
  });

  it('returns one HTML string per line with light/dark CSS variables', async () => {
    const lines = await highlighter.highlight('const a = 1;\nlet b = "<x>";', 'ts');
    expect(lines).toHaveLength(2);
    expect(lines![0]).toMatch(
      /<span style="--shiki-light:#[0-9A-Fa-f]{6};--shiki-dark:#[0-9A-Fa-f]{6}">const<\/span>/,
    );
    expect(lines![1]).toContain('&#60;x&#62;');
    expect(lines![1]).not.toContain('<x>');
  });

  it('returns null for unsupported languages', async () => {
    expect(await highlighter.highlight('puts 1', 'ruby')).toBeNull();
  });

  it('highlights every bundled language', async () => {
    for (const lang of [
      'ts',
      'js',
      'tsx',
      'json',
      'bash',
      'html',
      'css',
      'md',
      'diff',
      'yaml',
      'python',
      'go',
      'rust',
      'sql',
    ]) {
      const lines = await highlighter.highlight('a', lang);
      expect(lines, lang).toHaveLength(1);
    }
  });

  it('accepts custom themes', async () => {
    const custom = createShikiHighlighter({
      themes: {
        light: import('shiki/themes/min-light.mjs'),
        dark: import('shiki/themes/min-dark.mjs'),
      },
    });
    const lines = await custom.highlight('const a = 1', 'js');
    expect(lines![0]).toContain('--shiki-dark:');
  });
});

describe('renderMarkdown with shiki', () => {
  it('highlights fences and keeps colors through the sanitizer', async () => {
    const r = await renderMarkdown('```ts:a.ts\nconst a = 1;\n```', { highlighter });
    expect(r.html).toContain('<pre class="code-block shiki"><code class="language-ts">');
    expect(r.html).toMatch(
      /<span style="--shiki-light:#[0-9A-Fa-f]{6};--shiki-dark:#[0-9A-Fa-f]{6}">const<\/span>/,
    );
    expect(r.html).toContain('<span class="code-block-filename">a.ts</span>');
    expect(r.warnings).toEqual([]);
  });

  it('highlights the code without diff prefixes', async () => {
    const r = await renderMarkdown('```diff ts\n-const a = 1;\n+const a = 2;\n```', {
      highlighter,
    });
    expect(r.html).toContain(
      '<span class="line diff remove"><span class="diff-prefix">-</span><span style=',
    );
    expect(r.html).toMatch(/<span class="diff-prefix">\+<\/span><span style="[^"]+">const<\/span>/);
  });

  it('warns about unsupported languages and falls back to plain text', async () => {
    const r = await renderMarkdown('# t\n\n```ruby\nputs "<x>"\n```', { highlighter });
    expect(r.html).toContain(
      '<pre class="code-block"><code class="language-ruby"><span class="line">puts &quot;&lt;x&gt;&quot;</span>',
    );
    expect(r.warnings).toEqual([
      expect.objectContaining({ code: 'code-lang-unsupported', line: 3 }),
    ]);
  });

  it('does not highlight unlabelled or text fences', async () => {
    const r = await renderMarkdown('```\nplain\n```\n\n```text\nplain\n```', { highlighter });
    expect(r.html).not.toContain('shiki');
    expect(r.warnings).toEqual([]);
  });
});
