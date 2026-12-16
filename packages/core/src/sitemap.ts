import { escapeXml } from './feed.ts';

/** URLs per sitemap file (the protocol's limit); beyond it /sitemap.xml becomes an index. */
export const SITEMAP_URL_LIMIT = 50_000;

export interface SitemapAlternate {
  /** BCP 47 language tag, or "x-default". */
  hreflang: string;
  href: string;
}

export interface SitemapUrl {
  loc: string;
  lastModified?: Date;
  /** Language versions of the page, itself included (hreflang). */
  alternates?: SitemapAlternate[];
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>';

export function buildUrlset(urls: SitemapUrl[]): string {
  const body = urls
    .map((url) => {
      const lines = [`    <loc>${escapeXml(url.loc)}</loc>`];
      if (url.lastModified) lines.push(`    <lastmod>${url.lastModified.toISOString()}</lastmod>`);
      for (const alt of url.alternates ?? []) {
        lines.push(
          `    <xhtml:link rel="alternate" hreflang="${escapeXml(alt.hreflang)}" href="${escapeXml(alt.href)}"/>`,
        );
      }
      return `  <url>\n${lines.join('\n')}\n  </url>`;
    })
    .join('\n');
  return `${XML_HEAD}
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${body}${body ? '\n' : ''}</urlset>
`;
}

export function buildSitemapIndex(sitemaps: Array<{ loc: string; lastModified?: Date }>): string {
  const body = sitemaps
    .map(
      (s) =>
        `  <sitemap>\n    <loc>${escapeXml(s.loc)}</loc>${
          s.lastModified ? `\n    <lastmod>${s.lastModified.toISOString()}</lastmod>` : ''
        }\n  </sitemap>`,
    )
    .join('\n');
  return `${XML_HEAD}
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${body}${body ? '\n' : ''}</sitemapindex>
`;
}

/** Paths crawlers should stay out of: sign-in areas, previews and machine endpoints. */
export const ROBOTS_DISALLOW = [
  '/dashboard',
  '/admin',
  '/preview',
  '/api',
  '/mcp',
  '/oauth',
  '/search',
];

export function buildRobotsTxt(baseUrl: string): string {
  return `User-agent: *
${ROBOTS_DISALLOW.map((path) => `Disallow: ${path}`).join('\n')}

Sitemap: ${baseUrl}/sitemap.xml
`;
}
