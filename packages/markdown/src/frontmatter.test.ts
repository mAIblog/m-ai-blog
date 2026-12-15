import { describe, expect, it } from 'vite-plus/test';
import { parseFrontmatter, splitFrontmatter } from './frontmatter.ts';

describe('parseFrontmatter', () => {
  it('parses Zenn fields', () => {
    const r = parseFrontmatter(
      '---\ntitle: "Hello: world"\nemoji: "📝"\ntype: tech\ntopics: [react, ts]\npublished: true\npublished_at: 2026-12-15 09:00\nextra: 1\n---\n# Body\n',
    );
    expect(r.hasFrontmatter).toBe(true);
    expect(r.frontmatter).toEqual({
      title: 'Hello: world',
      emoji: '📝',
      type: 'tech',
      topics: ['react', 'ts'],
      published: true,
      publishedAt: '2026-12-15 09:00',
    });
    expect(r.data.extra).toBe(1);
    expect(r.body).toBe('# Body\n');
    expect(r.lineCount).toBe(9);
    expect(r.warnings).toEqual([]);
  });

  it('reads the toc switch and warns on a non-boolean value', () => {
    expect(parseFrontmatter('---\ntoc: false\n---\n').frontmatter.toc).toBe(false);
    const bad = parseFrontmatter('---\ntoc: "no"\n---\n');
    expect(bad.frontmatter.toc).toBeUndefined();
    expect(bad.warnings.map((w) => w.code)).toEqual(['frontmatter-field']);
  });

  it('returns the whole input as body without frontmatter', () => {
    const r = parseFrontmatter('# Title\n---\n');
    expect(r.hasFrontmatter).toBe(false);
    expect(r.body).toBe('# Title\n---\n');
    expect(r.frontmatter).toEqual({ topics: [] });
  });

  it('accepts an empty block, CRLF and a BOM', () => {
    expect(parseFrontmatter('---\n---\nbody').body).toBe('body');
    const crlf = parseFrontmatter(String.fromCharCode(0xfeff) + '---\r\ntitle: a\r\n---\r\nbody');
    expect(crlf.frontmatter.title).toBe('a');
    expect(crlf.body).toBe('body');
  });

  it('reports invalid YAML without throwing', () => {
    const r = parseFrontmatter('---\ntitle: [unclosed\n---\nbody');
    expect(r.warnings).toEqual([expect.objectContaining({ code: 'frontmatter-invalid' })]);
    expect(r.body).toBe('body');
    expect(r.frontmatter.topics).toEqual([]);
  });

  it('reports non-mapping frontmatter', () => {
    const r = parseFrontmatter('---\n- a\n- b\n---\n');
    expect(r.warnings[0]?.code).toBe('frontmatter-invalid');
  });

  it('validates field types', () => {
    const r = parseFrontmatter(
      '---\ntitle: 1\nemoji: ab\ntype: blog\ntopics: a\npublished: "yes"\npublished_at: 2026\n---\n',
    );
    expect(r.frontmatter).toEqual({ emoji: 'ab', topics: [] });
    const fields = r.warnings.map((w) => w.message.split(':')[0]);
    expect(fields).toEqual(['title', 'emoji', 'type', 'topics', 'published', 'published_at']);
    expect(r.warnings.every((w) => w.code === 'frontmatter-field')).toBe(true);
  });

  it('counts a multi code point emoji as one character', () => {
    expect(parseFrontmatter('---\nemoji: "👨‍👩‍👧"\n---\n').warnings).toEqual([]);
  });

  it('limits topics to five and drops non-strings', () => {
    const r = parseFrontmatter('---\ntopics: [a, b, c, d, e, f, {x: 1}, 42]\n---\n');
    expect(r.frontmatter.topics).toEqual(['a', 'b', 'c', 'd', 'e', 'f', '42']);
    expect(r.warnings.map((w) => w.message)).toEqual([
      expect.stringContaining('文字列以外'),
      expect.stringContaining('5 個まで'),
    ]);
  });
});

describe('splitFrontmatter', () => {
  it('requires the block to start on the first line', () => {
    expect(splitFrontmatter('\n---\na: 1\n---\n').yaml).toBeNull();
  });
});
