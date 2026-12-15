export interface TocEntry {
  /** 2 or 3 (an h1 in the body is listed as 2). */
  level: number;
  id: string;
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };

const decode = (s: string): string =>
  s.replace(/&(amp|lt|gt|quot|#39|#(\d+));/g, (m, name: string, num?: string) =>
    num ? String.fromCodePoint(Number(num)) : (ENTITIES[name] ?? m),
  );

/** A table of contents is shown only when it has at least this many entries. */
export const TOC_MIN_ENTRIES = 2;

/**
 * h2/h3 headings with ids from rendered article HTML (markdown-it-anchor output). The article
 * title is the page's h1, so an h1 in the body is listed at the h2 level.
 */
export function extractToc(html: string, maxLevel = 3): TocEntry[] {
  const toc: TocEntry[] = [];
  const re = /<h([1-6])\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>/g;
  for (const m of html.matchAll(re)) {
    const level = Math.max(2, Number(m[1]));
    if (level > maxLevel) continue;
    const text = decode(m[3]!.replace(/<[^>]*>/g, '')).trim();
    if (text) toc.push({ level, id: decode(m[2]!), text });
  }
  return toc;
}

/** The toc to show: none when the frontmatter turned it off or there are too few headings. */
export function visibleToc(html: string, enabled: boolean): TocEntry[] {
  if (!enabled) return [];
  const toc = extractToc(html);
  return toc.length >= TOC_MIN_ENTRIES ? toc : [];
}
