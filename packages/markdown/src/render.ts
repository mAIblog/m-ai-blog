// Ambient module types must reach consumers that compile this package from source.
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./vendor.d.ts" />
import MarkdownIt from 'markdown-it';
import type { Env, MarkdownIt as MarkdownItInstance, Token } from 'markdown-it';
import anchor from 'markdown-it-anchor';
import footnote from 'markdown-it-footnote';
import { splitFrontmatter } from './frontmatter.ts';
import { brPlugin } from './plugins/br.ts';
import { codePlugin, highlightFences } from './plugins/code.ts';
import { containerPlugin } from './plugins/container.ts';
import { embedPlugin } from './plugins/embed.ts';
import { fenceSlotPlugin, fillFenceSlots, renderFences } from './plugins/fences.ts';
import { imagePlugin } from './plugins/image.ts';
import { linkAttributesPlugin } from './plugins/link-attributes.ts';
import { mathPlugin } from './plugins/math.ts';
import { taskListPlugin } from './plugins/task-list.ts';
import { sanitizeHtml } from './sanitize.ts';
import type { MarkdownPlugin, RenderEnv, RenderOptions, RenderResult, TocItem } from './types.ts';

const DEFAULT_EXCERPT_LENGTH = 120;
const DEFAULT_TOC_MAX_LEVEL = 3;

export function createMarkdownIt(plugins: readonly MarkdownPlugin[] = []): MarkdownItInstance {
  const md = new MarkdownIt({ html: false, breaks: true, linkify: true });
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
  md.use(brPlugin)
    .use(mathPlugin)
    .use(footnote)
    .use(imagePlugin)
    .use(linkAttributesPlugin)
    .use(embedPlugin)
    .use(codePlugin)
    .use(fenceSlotPlugin)
    .use(taskListPlugin)
    .use(containerPlugin)
    .use(anchor, {
      level: [1, 2, 3, 4],
      permalink: anchor.permalink.ariaHidden({
        placement: 'before',
        class: 'header-anchor-link',
        symbol: '',
      }),
      tabIndex: false,
    });
  md.renderer.rules.footnote_block_open = () =>
    '<section class="footnotes">\n<span class="footnotes-title">脚注</span>\n<ol class="footnotes-list">\n';
  for (const plugin of plugins) md.use(plugin);
  return md;
}

let defaultInstance: MarkdownItInstance | undefined;
const pluginInstances = new WeakMap<readonly MarkdownPlugin[], MarkdownItInstance>();

function getMarkdownIt(plugins: readonly MarkdownPlugin[] | undefined): MarkdownItInstance {
  if (!plugins || plugins.length === 0) return (defaultInstance ??= createMarkdownIt());
  let md = pluginInstances.get(plugins);
  if (!md) {
    md = createMarkdownIt(plugins);
    pluginInstances.set(plugins, md);
  }
  return md;
}

function inlineText(token: Token | undefined): string {
  if (!token?.children) return '';
  return token.children
    .map((c) => {
      if (c.type === 'text' || c.type === 'code_inline') return c.content;
      if (c.type === 'math_inline' || c.type === 'math_inline_double') return c.content;
      if (c.type === 'softbreak' || c.type === 'hardbreak') return ' ';
      return '';
    })
    .join('');
}

function collectToc(tokens: Token[], maxLevel: number): TocItem[] {
  const toc: TocItem[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.type !== 'heading_open' || t.level !== 0) continue;
    const level = Number(t.tag.slice(1));
    const rawId = t.attrGet('id');
    const id = rawId === null ? '' : String(rawId);
    if (level > maxLevel || !id) continue;
    toc.push({ level, id, text: inlineText(tokens[i + 1]).trim() });
  }
  return toc;
}

// Paragraphs inside these blocks are not used for the excerpt.
const EXCERPT_SKIP = new Set([
  'list_item_open',
  'blockquote_open',
  'footnote_block_open',
  'container_details_open',
]);

function collectExcerpt(tokens: Token[], maxLength: number): string {
  const parts: string[] = [];
  const stack: string[] = [];
  let length = 0;
  for (let i = 0; i < tokens.length && length <= maxLength; i++) {
    const t = tokens[i]!;
    if (t.nesting === 1) stack.push(t.type);
    else if (t.nesting === -1) stack.pop();
    if (t.type !== 'inline' || tokens[i - 1]?.type !== 'paragraph_open') continue;
    if (stack.some((type) => EXCERPT_SKIP.has(type))) continue;
    const text = (t.children ?? [])
      .map((c) =>
        c.type === 'text' || c.type === 'code_inline'
          ? c.content
          : c.type === 'softbreak' || c.type === 'hardbreak'
            ? ' '
            : '',
      )
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (text === '') continue;
    parts.push(text);
    length += text.length + 1;
  }
  const chars = Array.from(parts.join(' '));
  return chars.length > maxLength
    ? `${chars.slice(0, maxLength).join('').trimEnd()}…`
    : chars.join('');
}

/** Renders Zenn compatible Markdown to sanitized HTML. Works in Workers, browsers and Node. */
export async function renderMarkdown(
  markdown: string,
  opts: RenderOptions = {},
): Promise<RenderResult> {
  let source = markdown;
  let lineOffset = 0;
  if (opts.frontmatter !== 'keep') {
    const split = splitFrontmatter(markdown);
    source = split.body;
    lineOffset = split.lineCount;
  }

  const md = getMarkdownIt(opts.plugins);
  const env: RenderEnv & Env = {
    internalOrigins: (opts.internalOrigins ?? []).flatMap((o) => {
      try {
        return [new URL(o).origin];
      } catch {
        return [];
      }
    }),
    lineOffset,
    warnings: [],
  };
  if (opts.docId !== undefined) env.docId = opts.docId;

  const tokens = md.parse(source, env);
  // Plugin fences first: the blocks they take are no longer code to highlight.
  const fenceSlots = await renderFences(tokens, opts.fences, env);
  await highlightFences(tokens, opts.highlighter, env);
  const rawHtml = md.renderer.render(tokens, md.options, env);
  const sanitized = sanitizeHtml(rawHtml, opts.sanitize);
  if (sanitized.removedTags.length > 0 || sanitized.removedAttrs.length > 0) {
    const removed = [
      ...new Set([...sanitized.removedTags.map((t) => `<${t}>`), ...sanitized.removedAttrs]),
    ];
    env.warnings.push({
      code: 'html-sanitized',
      message: `許可されていない HTML を取り除きました: ${removed.join(', ')}`,
    });
  }

  return {
    html: fillFenceSlots(sanitized.html, fenceSlots),
    toc: collectToc(tokens, opts.tocMaxLevel ?? DEFAULT_TOC_MAX_LEVEL),
    excerpt: collectExcerpt(tokens, opts.excerptLength ?? DEFAULT_EXCERPT_LENGTH),
    warnings: env.warnings,
  };
}
