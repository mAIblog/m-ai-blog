import { describe, expect, it } from 'vite-plus/test';
import { buildRobotsTxt, buildSitemapIndex, buildUrlset } from './sitemap.ts';

describe('sitemap XML', () => {
  it('escapes URLs and writes lastmod and hreflang alternates', () => {
    const xml = buildUrlset([
      {
        loc: 'https://x.test/@a/p?lang=en&x="1"',
        lastModified: new Date('2026-12-01T00:00:00Z'),
        alternates: [{ hreflang: 'en', href: 'https://x.test/@a/p?lang=en' }],
      },
      { loc: 'https://x.test/' },
    ]);
    expect(xml).toContain('<loc>https://x.test/@a/p?lang=en&amp;x=&quot;1&quot;</loc>');
    expect(xml).toContain('<lastmod>2026-12-01T00:00:00.000Z</lastmod>');
    expect(xml).toContain(
      '<xhtml:link rel="alternate" hreflang="en" href="https://x.test/@a/p?lang=en"/>',
    );
    expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
    expect(xml.match(/<url>/g)).toHaveLength(2);
  });

  it('writes an empty urlset and a sitemap index', () => {
    expect(buildUrlset([])).toContain('<urlset');
    const index = buildSitemapIndex([{ loc: 'https://x.test/sitemap.xml?page=1' }]);
    expect(index).toContain('<sitemapindex');
    expect(index).toContain('<loc>https://x.test/sitemap.xml?page=1</loc>');
  });

  it('keeps crawlers out of private areas and names the sitemap', () => {
    const robots = buildRobotsTxt('https://x.test');
    for (const path of ['/dashboard', '/admin', '/preview', '/api', '/mcp', '/oauth']) {
      expect(robots).toContain(`Disallow: ${path}\n`);
    }
    expect(robots).toContain('Sitemap: https://x.test/sitemap.xml');
  });
});
