import type { Renderer } from '@m-ai-blog/core';
import { renderMarkdown, type FenceRenderer, type MarkdownPlugin } from '@m-ai-blog/markdown';
import { getShikiHighlighter } from '@m-ai-blog/markdown/shiki';

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;',
  );

const EXCERPT_LENGTH = 160;

export interface MarkdownRendererOptions {
  /** Links to these origins are treated as internal (no target/rel). */
  internalOrigins?: string[];
  /** Syntax highlighting with Shiki (default true). */
  highlight?: boolean;
  /** Extra markdown-it plugins (from enabled plugins), resolved per render. */
  plugins?: () => Promise<MarkdownPlugin[]>;
  /** Fence renderers (from enabled plugins), resolved per render. */
  fences?: () => Promise<FenceRenderer[]>;
}

/** Zenn compatible renderer from packages/markdown, with Shiki highlighting. */
export function createMarkdownRenderer(options: MarkdownRendererOptions = {}): Renderer {
  return {
    async render(markdown) {
      const [plugins, fences] = await Promise.all([
        options.plugins ? options.plugins() : [],
        options.fences ? options.fences() : [],
      ]);
      const result = await renderMarkdown(markdown, {
        ...(plugins.length > 0 && { plugins }),
        ...(fences.length > 0 && { fences }),
        ...(options.highlight !== false && { highlighter: getShikiHighlighter() }),
        internalOrigins: options.internalOrigins ?? [],
        excerptLength: EXCERPT_LENGTH,
      });
      return { html: result.html, excerpt: result.excerpt, warnings: result.warnings };
    },
  };
}

/**
 * Minimal fallback renderer (tests, tooling). Escapes everything and keeps paragraphs;
 * never emits raw user HTML.
 */
export const plainTextRenderer: Renderer = {
  async render(markdown) {
    const paragraphs = markdown
      .replaceAll('\r\n', '\n')
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    const html = paragraphs
      .map((p) => `<p>${escapeHtml(p).replaceAll('\n', '<br>')}</p>`)
      .join('\n');
    const text = paragraphs
      .join(' ')
      .replace(/[#>*_`~[\]()!-]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      html,
      excerpt: text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH)}…` : text,
    };
  },
};
