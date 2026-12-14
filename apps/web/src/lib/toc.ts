export interface TocEntry {
  level: number;
  id: string;
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };

const decode = (s: string): string =>
  s.replace(/&(amp|lt|gt|quot|#39|#(\d+));/g, (m, name: string, num?: string) =>
    num ? String.fromCodePoint(Number(num)) : (ENTITIES[name] ?? m),
  );

/** h2/h3 headings with ids from rendered article HTML (markdown-it-anchor output). */
export function extractToc(html: string, maxLevel = 3): TocEntry[] {
  const toc: TocEntry[] = [];
  const re = /<h([1-6])\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>/g;
  for (const m of html.matchAll(re)) {
    const level = Number(m[1]);
    if (level < 2 || level > maxLevel) continue;
    const text = decode(m[3]!.replace(/<[^>]*>/g, '')).trim();
    if (text) toc.push({ level, id: decode(m[2]!), text });
  }
  return toc;
}
