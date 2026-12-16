/** Longest search query accepted, in characters (code points). */
export const MAX_SEARCH_QUERY_LENGTH = 100;
/** Most words in one query; every word must match (AND). */
export const MAX_SEARCH_TERMS = 5;
/** Results per search or topic page. */
export const SEARCH_PAGE_SIZE = 20;
/** Deepest page served: keeps a single query's cost bounded (LIKE scans, design §4.3). */
export const MAX_SEARCH_PAGE = 10;
/** Longest topic kept in the topic index (longer ones are not linked or listed). */
export const MAX_TOPIC_LENGTH = 64;

export type SearchQuery =
  | { ok: true; text: string; terms: string[] }
  | { ok: false; reason: 'empty' | 'too_long' | 'too_many_terms' };

/**
 * Splits a query into words on any whitespace (including the ideographic space), dropping
 * duplicates. Matching is substring (LIKE), case-insensitive for ASCII only, like SQLite.
 */
export function parseSearchQuery(raw: string | null | undefined): SearchQuery {
  const text = (raw ?? '').replace(/\s+/gu, ' ').trim();
  if (text === '') return { ok: false, reason: 'empty' };
  if (charLength(text) > MAX_SEARCH_QUERY_LENGTH) return { ok: false, reason: 'too_long' };
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const term of text.split(' ')) {
    const key = asciiLower(term);
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  if (terms.length > MAX_SEARCH_TERMS) return { ok: false, reason: 'too_many_terms' };
  return { ok: true, text, terms };
}

/** Length in code points (a surrogate pair counts once). */
export function charLength(s: string): number {
  let n = 0;
  for (const _ of s) n += 1;
  return n;
}

/** Lowercases A-Z only, like SQLite's lower() and LIKE. */
export const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/**
 * The form a topic is indexed and linked under: spaces trimmed, ASCII lowercased. Must agree
 * with the triggers of migration 0020 (`lower(trim(value))`). Null when it cannot be indexed.
 */
export function normalizeTopic(topic: unknown): string | null {
  if (typeof topic !== 'string') return null;
  const value = asciiLower(topic.replace(/^ +| +$/g, ''));
  if (value === '' || value.length > MAX_TOPIC_LENGTH) return null;
  return value;
}

/** Indexed topics of a frontmatter object, in order and without duplicates. */
export function topicsFromFrontmatter(frontmatter: Record<string, unknown>): string[] {
  const topics = frontmatter.topics;
  if (!Array.isArray(topics)) return [];
  const out: string[] = [];
  for (const t of topics) {
    const topic = normalizeTopic(t);
    if (topic && !out.includes(topic)) out.push(topic);
  }
  return out;
}

/** Escapes LIKE wildcards for `ESCAPE '\\'`. */
export const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code =
        name[1] === 'x' || name[1] === 'X'
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
  });

/**
 * The text a public page shows, from the rendered and sanitized HTML of a revision: comments,
 * hidden source (script, style, template, noscript, the TeX annotation of KaTeX) and every tag
 * with its attributes are dropped, entities decoded. Code blocks are shown, so they stay.
 * Search indexes this (revisions.search_text), never the Markdown source.
 */
export function htmlToSearchText(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
      .replace(/<(script|style|template|noscript|annotation)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<[^>]*>?/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A short window of a search document (plain text, see htmlToSearchText) around the first word
 * found, for the result list. Null when no word occurs in it (the title matched).
 */
export function searchSnippet(body: string, terms: string[], radius = 60): string | null {
  const text = body.replace(/\s+/g, ' ').trim();
  const lower = asciiLower(text);
  let at = -1;
  let len = 0;
  for (const term of terms) {
    const i = lower.indexOf(asciiLower(term));
    if (i >= 0 && (at < 0 || i < at)) {
      at = i;
      len = term.length;
    }
  }
  if (at < 0) return null;
  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, at + len + radius);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}
