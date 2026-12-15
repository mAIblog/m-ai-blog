import { parseDocument } from 'yaml';
import type { MarkdownWarning } from './types.ts';

export interface Frontmatter {
  title?: string;
  emoji?: string;
  type?: 'tech' | 'idea';
  topics: string[];
  published?: boolean;
  /** Raw `published_at` value, e.g. "2026-12-15 09:00". */
  publishedAt?: string;
  /** mAIblog extension: `false` hides the table of contents on the article page. */
  toc?: boolean;
}

export interface FrontmatterResult {
  frontmatter: Frontmatter;
  /** All keys as parsed, including unknown ones. */
  data: Record<string, unknown>;
  /** Markdown after the frontmatter block. */
  body: string;
  hasFrontmatter: boolean;
  /** Number of lines taken by the frontmatter block (0 when absent). */
  lineCount: number;
  warnings: MarkdownWarning[];
}

const FRONTMATTER_RE = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;
const BOM = 0xfeff;
const MAX_TOPICS = 5;

export function splitFrontmatter(markdown: string): {
  yaml: string | null;
  body: string;
  lineCount: number;
} {
  const src = markdown.charCodeAt(0) === BOM ? markdown.slice(1) : markdown;
  const m = FRONTMATTER_RE.exec(src);
  if (!m) return { yaml: null, body: markdown, lineCount: 0 };
  const block = m[0];
  const lineCount = block.split('\n').length - (block.endsWith('\n') ? 1 : 0);
  return { yaml: m[1] ?? '', body: src.slice(block.length), lineCount };
}

function countGraphemes(s: string): number {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].length;
  }
  return Array.from(s).length;
}

export function parseFrontmatter(markdown: string): FrontmatterResult {
  const { yaml, body, lineCount } = splitFrontmatter(markdown);
  const warnings: MarkdownWarning[] = [];
  const result: FrontmatterResult = {
    frontmatter: { topics: [] },
    data: {},
    body,
    hasFrontmatter: yaml !== null,
    lineCount,
    warnings,
  };
  if (yaml === null || yaml.trim() === '') return result;

  const doc = parseDocument(yaml, { prettyErrors: false });
  if (doc.errors.length > 0) {
    warnings.push({
      code: 'frontmatter-invalid',
      message: `frontmatter の YAML を解釈できません: ${doc.errors[0]?.message ?? ''}`,
      line: 1,
    });
    return result;
  }
  const value: unknown = doc.toJS();
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    warnings.push({
      code: 'frontmatter-invalid',
      message: 'frontmatter はキーと値の組で書いてください',
      line: 1,
    });
    return result;
  }
  const data = value as Record<string, unknown>;
  result.data = data;
  const fm = result.frontmatter;
  const fieldWarning = (key: string, message: string) =>
    warnings.push({ code: 'frontmatter-field', message: `${key}: ${message}` });

  if (data.title !== undefined) {
    if (typeof data.title === 'string') fm.title = data.title;
    else fieldWarning('title', '文字列で指定してください');
  }
  if (data.emoji !== undefined) {
    if (typeof data.emoji === 'string') {
      fm.emoji = data.emoji;
      if (countGraphemes(data.emoji) !== 1) fieldWarning('emoji', '絵文字は 1 文字にしてください');
    } else fieldWarning('emoji', '文字列で指定してください');
  }
  if (data.type !== undefined) {
    if (data.type === 'tech' || data.type === 'idea') fm.type = data.type;
    else fieldWarning('type', 'tech か idea を指定してください');
  }
  if (data.topics !== undefined) {
    if (Array.isArray(data.topics)) {
      fm.topics = data.topics
        .filter((t): t is string | number => typeof t === 'string' || typeof t === 'number')
        .map((t) => String(t).trim())
        .filter((t) => t !== '');
      if (fm.topics.length !== data.topics.length)
        fieldWarning('topics', '文字列以外の要素を無視しました');
      if (fm.topics.length > MAX_TOPICS)
        fieldWarning('topics', `トピックは ${MAX_TOPICS} 個までにしてください`);
    } else fieldWarning('topics', '配列で指定してください');
  }
  if (data.published !== undefined) {
    if (typeof data.published === 'boolean') fm.published = data.published;
    else fieldWarning('published', 'true か false を指定してください');
  }
  if (data.published_at !== undefined) {
    if (typeof data.published_at === 'string') fm.publishedAt = data.published_at;
    else fieldWarning('published_at', '"YYYY-MM-DD hh:mm" 形式の文字列で指定してください');
  }
  if (data.toc !== undefined) {
    if (typeof data.toc === 'boolean') fm.toc = data.toc;
    else fieldWarning('toc', 'true か false を指定してください');
  }
  return result;
}
