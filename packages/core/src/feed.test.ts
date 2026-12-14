import { describe, expect, it } from 'vite-plus/test';
import { buildAtom, buildRss, escapeXml, type Feed } from './feed.ts';

const feed: Feed = {
  title: 'A & B',
  description: null,
  link: 'https://x.test/',
  selfUrl: 'https://x.test/feed.xml',
  updatedAt: new Date('2026-12-15T00:00:00Z'),
  items: [
    {
      id: 'https://x.test/@a/p',
      title: '<script>',
      link: 'https://x.test/@a/p',
      publishedAt: new Date('2026-12-14T00:00:00Z'),
      updatedAt: new Date('2026-12-15T00:00:00Z'),
      summary: 'sum',
      contentHtml: '<p>]]></p>',
      authorName: 'A',
    },
  ],
};

describe('feeds', () => {
  it('escapes XML', () => {
    expect(escapeXml(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&apos;');
  });

  it('builds RSS with safe CDATA', () => {
    const xml = buildRss(feed);
    expect(xml).toContain('<title>A &amp; B</title>');
    expect(xml).toContain('<title>&lt;script&gt;</title>');
    expect(xml).toContain('<![CDATA[<p>]]]]><![CDATA[></p>]]>');
  });

  it('builds Atom', () => {
    const xml = buildAtom(feed);
    expect(xml).toContain('<updated>2026-12-15T00:00:00.000Z</updated>');
    expect(xml).toContain('<content type="html">&lt;p&gt;]]&gt;&lt;/p&gt;</content>');
  });
});
