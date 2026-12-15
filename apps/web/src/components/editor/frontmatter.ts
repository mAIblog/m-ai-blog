import { isReservedSlug } from '@m-ai-blog/core';

/** Editable frontmatter fields; unknown keys are kept as they are. */
export interface FrontmatterFields {
  emoji: string;
  topics: string[];
  /** Table of contents on the article page; saved only as `toc: false` (absent = shown). */
  toc: boolean;
}

export const MAX_TOPICS = 5;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function readFrontmatter(
  raw: unknown,
): FrontmatterFields & { rest: Record<string, unknown> } {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  const record = isRecord(value) ? value : {};
  const { emoji, topics, toc, ...rest } = record;
  return {
    emoji: typeof emoji === 'string' ? emoji : '',
    topics: Array.isArray(topics) ? topics.filter((t): t is string => typeof t === 'string') : [],
    // Same rule as the public page (core tocEnabled): only `false` hides it.
    toc: toc !== false,
    rest,
  };
}

/** Splits comma, ideographic comma or whitespace separated topics (lowercase, unique, max 5). */
export function parseTopics(input: string): string[] {
  const seen = new Set<string>();
  for (const part of input.split(/[,、\s]+/)) {
    const topic = part.trim().replace(/^#/, '').toLowerCase();
    if (topic) seen.add(topic);
  }
  return [...seen].slice(0, MAX_TOPICS);
}

export function buildFrontmatter(
  fields: FrontmatterFields,
  rest: Record<string, unknown> = {},
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...rest };
  if (fields.emoji.trim()) result.emoji = fields.emoji.trim();
  if (fields.topics.length > 0) result.topics = fields.topics;
  // On is the default: write nothing rather than `toc: true`.
  if (!fields.toc) result.toc = false;
  return result;
}

const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,98}[a-z0-9]$|^[a-z0-9]$/;

/** Mirrors the server rule (packages/core SLUG_PATTERN); null when valid. */
export function slugError(slug: string): string | null {
  if (!SLUG_PATTERN.test(slug)) {
    return 'slug は半角英小文字・数字・ハイフン・アンダースコア (1〜100 文字、先頭と末尾は英数字) で指定してください';
  }
  if (isReservedSlug(slug)) return `「${slug}」はページの URL と重なるため使えません`;
  return null;
}
