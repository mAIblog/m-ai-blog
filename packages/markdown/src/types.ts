import type { MarkdownIt } from 'markdown-it';

export type MarkdownPlugin = (md: MarkdownIt) => void;

export type WarningCode =
  | 'math-error'
  | 'embed-invalid'
  | 'embed-unsupported'
  | 'code-lang-unsupported'
  | 'html-sanitized'
  | 'frontmatter-invalid'
  | 'frontmatter-field'
  | 'fence-render';

export interface MarkdownWarning {
  code: WarningCode;
  message: string;
  /** 1-based line in the original source (frontmatter included), when known. */
  line?: number;
}

export interface TocItem {
  level: number;
  id: string;
  text: string;
}

/**
 * Highlights a code block. Returns the inner HTML of each line, or null when the
 * language is not supported (the block is then rendered as plain text).
 */
export interface CodeHighlighter {
  highlight(code: string, lang: string): Promise<string[] | null>;
}

/** What a fence renderer can do besides returning HTML. */
export interface FenceRenderContext {
  /** The fence language as written (lower-cased). */
  lang: string;
  /** Adds a render warning, pointing at the fence. */
  warn(message: string): void;
}

/**
 * Replaces fenced code blocks of some languages with HTML produced asynchronously (diagrams
 * and the like). The HTML goes through an SVG-aware sanitizer of its own (sanitizeFenceHtml)
 * after the document sanitizer, so it never widens what Markdown authors can write directly.
 */
export interface FenceRenderer {
  /** Fence languages handled (compared lower-case). */
  langs: readonly string[];
  /** HTML that replaces the block, or null to leave it as a code block. */
  render(code: string, ctx: FenceRenderContext): Promise<string | null>;
}

export interface SanitizeOptions {
  /** Extra tags/attributes to allow, merged into the built-in allow list. */
  allowList?: Record<string, string[]>;
  /** Extra allowed iframe src patterns (YouTube is always allowed). */
  iframeSrcPatterns?: RegExp[];
}

export interface RenderOptions {
  /** Syntax highlighter. Without it code blocks are rendered as escaped plain text. */
  highlighter?: CodeHighlighter;
  /** markdown-it plugins applied after the built-in ones. */
  plugins?: MarkdownPlugin[];
  /** Asynchronous renderers for fenced blocks of particular languages (e.g. diagrams). */
  fences?: readonly FenceRenderer[];
  /** Prefix for footnote ids, to keep them unique when several documents share a page. */
  docId?: string;
  /** Links to these origins are treated as internal (no target/rel attributes). */
  internalOrigins?: string[];
  /** Max length (code points) of the excerpt. Default 120. */
  excerptLength?: number;
  /** Deepest heading level included in the toc. Default 3. */
  tocMaxLevel?: number;
  /** A leading frontmatter block is stripped by default. */
  frontmatter?: 'strip' | 'keep';
  sanitize?: SanitizeOptions;
}

export interface RenderResult {
  html: string;
  toc: TocItem[];
  excerpt: string;
  warnings: MarkdownWarning[];
}

/** Per-render state shared with plugins through markdown-it's env. */
export interface RenderEnv {
  docId?: string;
  internalOrigins: string[];
  lineOffset: number;
  warnings: MarkdownWarning[];
}

export function isRenderEnv(env: unknown): env is RenderEnv {
  return typeof env === 'object' && env !== null && Array.isArray((env as RenderEnv).warnings);
}

export function pushWarning(
  env: unknown,
  warning: Omit<MarkdownWarning, 'line'>,
  map?: [number, number] | null,
): void {
  if (!isRenderEnv(env)) return;
  env.warnings.push(map ? { ...warning, line: map[0] + 1 + env.lineOffset } : warning);
}
