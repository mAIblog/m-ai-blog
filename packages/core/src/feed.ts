export interface FeedItem {
  id: string;
  title: string;
  link: string;
  publishedAt: Date;
  updatedAt: Date;
  summary: string | null;
  contentHtml: string | null;
  authorName: string;
}

export interface Feed {
  title: string;
  description: string | null;
  /** HTML page of the feed. */
  link: string;
  /** URL of the feed itself. */
  selfUrl: string;
  updatedAt: Date;
  items: FeedItem[];
}

export const escapeXml = (value: string): string =>
  value.replace(/[<>&'"]/g, (c) =>
    c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : c === "'" ? '&apos;' : '&quot;',
  );

// CDATA cannot contain "]]>", so split it across sections.
const cdata = (value: string): string =>
  `<![CDATA[${value.replaceAll(']]>', ']]]]><![CDATA[>')}]]>`;

export function buildRss(feed: Feed): string {
  const items = feed.items
    .map(
      (item) => `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${escapeXml(item.link)}</link>
      <guid isPermaLink="true">${escapeXml(item.link)}</guid>
      <pubDate>${item.publishedAt.toUTCString()}</pubDate>
      <dc:creator>${escapeXml(item.authorName)}</dc:creator>${
        item.summary ? `\n      <description>${escapeXml(item.summary)}</description>` : ''
      }${item.contentHtml ? `\n      <content:encoded>${cdata(item.contentHtml)}</content:encoded>` : ''}
    </item>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${escapeXml(feed.title)}</title>
    <link>${escapeXml(feed.link)}</link>
    <description>${escapeXml(feed.description ?? feed.title)}</description>
    <atom:link href="${escapeXml(feed.selfUrl)}" rel="self" type="application/rss+xml"/>
    <lastBuildDate>${feed.updatedAt.toUTCString()}</lastBuildDate>
${items}
  </channel>
</rss>
`;
}

export function buildAtom(feed: Feed): string {
  const entries = feed.items
    .map(
      (item) => `  <entry>
    <title>${escapeXml(item.title)}</title>
    <link rel="alternate" type="text/html" href="${escapeXml(item.link)}"/>
    <id>${escapeXml(item.id)}</id>
    <published>${item.publishedAt.toISOString()}</published>
    <updated>${item.updatedAt.toISOString()}</updated>
    <author><name>${escapeXml(item.authorName)}</name></author>${
      item.summary ? `\n    <summary>${escapeXml(item.summary)}</summary>` : ''
    }${item.contentHtml ? `\n    <content type="html">${escapeXml(item.contentHtml)}</content>` : ''}
  </entry>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${escapeXml(feed.title)}</title>${
    feed.description ? `\n  <subtitle>${escapeXml(feed.description)}</subtitle>` : ''
  }
  <link rel="alternate" type="text/html" href="${escapeXml(feed.link)}"/>
  <link rel="self" type="application/atom+xml" href="${escapeXml(feed.selfUrl)}"/>
  <id>${escapeXml(feed.selfUrl)}</id>
  <updated>${feed.updatedAt.toISOString()}</updated>
${entries}
</feed>
`;
}
