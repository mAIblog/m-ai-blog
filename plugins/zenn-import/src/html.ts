// Types of turndown live in vendor.d.ts (the published ones need the DOM lib); the reference
// makes them visible to packages that compile this file through an import.
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./vendor.d.ts" />
import TurndownService, { type TurndownNode } from 'turndown';
import { parseHTML } from 'linkedom/worker';
import type { ImportWarning } from './types.ts';

// Zenn's rendered article HTML (body_html of the Zenn API) back to Zenn Markdown. Zenn's own
// elements (messages, accordions, code blocks with file names and diffs, KaTeX, embeds, footnotes,
// image widths) become Zenn syntax again. Everything else becomes plain Markdown: no raw HTML is
// ever emitted, so what cannot be expressed is dropped to its text or a plain link.

const ZENN_ORIGIN = 'https://zenn.dev';

/** Embeds Zenn Markdown knows ("@[kind](url)"); the renderer shows unsupported ones as links. */
const EMBED_KINDS = new Set([
  'card',
  'tweet',
  'github',
  'gist',
  'codepen',
  'codesandbox',
  'stackblitz',
  'jsfiddle',
  'slideshare',
  'speakerdeck',
  'docswell',
  'figma',
  'blueprintue',
]);

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  js: 'js',
  mjs: 'js',
  cjs: 'js',
  jsx: 'jsx',
  ts: 'ts',
  mts: 'ts',
  tsx: 'tsx',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  sh: 'sh',
  bash: 'bash',
  zsh: 'zsh',
  yml: 'yaml',
  yaml: 'yaml',
  json: 'json',
  toml: 'toml',
  md: 'markdown',
  html: 'html',
  css: 'css',
  scss: 'scss',
  sql: 'sql',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  vue: 'vue',
  svelte: 'svelte',
  dart: 'dart',
  tf: 'hcl',
};

export interface ConvertedArticle {
  markdown: string;
  warnings: ImportWarning[];
}

const hasClass = (node: TurndownNode, name: string): boolean =>
  node.nodeType === 1 && node.classList.contains(name);

const isElement = (node: TurndownNode, name: string): boolean => node.nodeName === name;

const text = (node: TurndownNode | null): string => node?.textContent ?? '';

/** A fence longer than any run of the fence character inside the code. */
function fenceFor(code: string): string {
  const longest = Math.max(0, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** ":::" or more colons, so a container never closes on an inner one. */
function colonsFor(content: string): string {
  const longest = Math.max(0, ...[...content.matchAll(/^(:{3,})/gm)].map((m) => m[1]!.length));
  return ':'.repeat(Math.max(3, longest + 1));
}

function decodeData(value: string | null): string {
  if (!value) return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const isHttpUrl = (value: string): boolean => /^https?:\/\/[^\s]+$/i.test(value);

/** Absolute http(s) URL (relative ones are on zenn.dev); null for other schemes. */
function absoluteUrl(href: string | null): string | null {
  if (!href) return null;
  const value = href.trim();
  if (value.startsWith('#')) return value;
  try {
    const url = new URL(value, ZENN_ORIGIN);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Markdown link destinations: wrap in <> when they contain spaces or parentheses. */
const destination = (url: string): string =>
  /[\s()<>]/.test(url) ? `<${url.replaceAll(/[<>]/g, encodeURIComponent)}>` : url;

function languageOf(pre: TurndownNode, fileName: string | null): string {
  for (const el of [pre, pre.querySelector('code')]) {
    const cls = el?.getAttribute('class') ?? '';
    const m = /(?:^|\s)language-(?:diff-)?([\w+#.-]+)/.exec(cls);
    if (m && m[1] !== 'diff') return m[1]!.toLowerCase();
  }
  const ext = fileName?.split('.').at(-1)?.toLowerCase();
  if (fileName && /^dockerfile$/i.test(fileName)) return 'dockerfile';
  return (ext && LANGUAGE_BY_EXTENSION[ext]) ?? '';
}

export function zennHtmlToMarkdown(html: string): ConvertedArticle {
  const warnings: ImportWarning[] = [];
  const warn = (code: string, message: string) => {
    if (!warnings.some((w) => w.code === code && w.message === message)) {
      warnings.push({ code, message });
    }
  };
  const { document } = parseHTML(`<!doctype html><html><head></head><body>${html}</body></html>`);
  const service = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined',
  });
  // Besides Markdown's own characters, "<" (no raw HTML) and "$" (KaTeX) must stay literal.
  const baseEscape = service.escape.bind(service);
  service.escape = (value: string) =>
    baseEscape(value).replaceAll('<', '\\<').replaceAll('$', '\\$');
  const inner = (node: TurndownNode): string => service.turndown(node).trim();

  const codeBlock = (pre: TurndownNode, fileName: string | null): string => {
    const code = text(pre.querySelector('code') ?? pre).replace(/\n$/, '');
    const diff =
      pre.querySelector('.diff') !== null ||
      /language-diff/.test(
        `${pre.getAttribute('class') ?? ''} ${pre.querySelector('code')?.getAttribute('class') ?? ''}`,
      );
    let lang = languageOf(pre, fileName);
    if (!lang && (fileName || !diff)) {
      warn(
        'code-language',
        'Zenn の HTML にはコードブロックの言語名が残らないため、ファイル名から推定できないものは言語名なしにしました',
      );
    }
    if (!lang && fileName) lang = 'text';
    let info = diff ? (lang ? `diff ${lang}` : 'diff') : lang;
    if (fileName) info += `:${fileName.replaceAll(/[\n`]/g, '')}`;
    const fence = fenceFor(code);
    return `\n\n${fence}${info}\n${code}\n${fence}\n\n`;
  };

  // Rules added later take precedence (turndown keeps them in reverse order).
  service.remove([
    'script',
    'style',
    'noscript',
    'template',
    'object',
    'embed',
    'form',
    'button',
    'select',
    'textarea',
    'canvas',
    'svg',
    'head',
  ]);

  service.addRule('heading', {
    filter: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
    replacement: (content, node) => {
      const level = Number(node.nodeName.charAt(1));
      const title = content.replaceAll(/\s*\n\s*/g, ' ').trim();
      return title ? `\n\n${'#'.repeat(level)} ${title}\n\n` : '';
    },
  });

  service.addRule('link', {
    filter: (node) => isElement(node, 'A') && node.hasAttribute('href'),
    replacement: (content, node) => {
      const href = absoluteUrl(node.getAttribute('href'));
      if (!href) {
        warn('link-dropped', 'http(s) 以外のリンクはテキストだけにしました');
        return content;
      }
      const label = content.trim();
      if (!label) return `<${href}>`;
      return `[${label}](${destination(href)})`;
    },
  });

  service.addRule('image', {
    filter: 'img',
    replacement: (_content, node) => {
      const src = absoluteUrl(node.getAttribute('src'));
      if (!src || src.startsWith('#')) {
        warn('image-dropped', 'URL の読めない画像を取り除きました');
        return '';
      }
      const alt = (node.getAttribute('alt') ?? '')
        .replaceAll(/[[\]\\]/g, '\\$&')
        .replaceAll(/\s+/g, ' ');
      const width = /^\d+$/.test(node.getAttribute('width') ?? '')
        ? ` =${node.getAttribute('width')}x`
        : '';
      return `![${alt}](${destination(src)}${width})`;
    },
  });

  service.addRule('listItem', {
    filter: 'li',
    replacement: (content, node) => {
      const parent = node.parentNode;
      let prefix = '- ';
      if (parent && isElement(parent, 'OL')) {
        const start = Number(parent.getAttribute('start') ?? '1') || 1;
        const index = Array.from(parent.childNodes)
          .filter((c) => isElement(c, 'LI'))
          .indexOf(node);
        prefix = `${start + Math.max(0, index)}. `;
      }
      const body = content
        .replace(/^\n+/, '')
        .replace(/\n+$/, '\n')
        .replaceAll('\n', `\n${' '.repeat(prefix.length)}`);
      const last =
        Array.from(parent?.childNodes ?? [])
          .filter((c) => isElement(c, 'LI'))
          .at(-1) === node;
      return `${prefix}${body}${!last && !body.endsWith('\n') ? '\n' : ''}`;
    },
  });

  service.addRule('strikethrough', {
    filter: ['s', 'del', 'strike'],
    replacement: (content) => (content.trim() ? `~~${content}~~` : ''),
  });

  service.addRule('taskListItem', {
    filter: (node) => isElement(node, 'INPUT') && node.getAttribute('type') === 'checkbox',
    replacement: (_content, node) => {
      const mark = node.hasAttribute('checked') ? '[x]' : '[ ]';
      return /^\s/.test(node.nextSibling?.textContent ?? '') ? mark : `${mark} `;
    },
  });

  service.addRule('formControl', {
    filter: (node) => isElement(node, 'INPUT') && node.getAttribute('type') !== 'checkbox',
    replacement: () => '',
  });

  service.addRule('table', {
    filter: 'table',
    replacement: (_content, node) => {
      const rows = Array.from(node.querySelectorAll('tr'));
      if (rows.length === 0) return '';
      const cell = (c: TurndownNode) =>
        inner(c)
          .replaceAll(/\s*\n+\s*/g, ' ')
          .replaceAll('|', '\\|') || ' ';
      const cellsOf = (row: TurndownNode) =>
        Array.from(row.childNodes).filter((c) => isElement(c, 'TH') || isElement(c, 'TD'));
      const header = cellsOf(rows[0]!);
      const width = Math.max(1, ...rows.map((r) => cellsOf(r).length));
      const align = (c: TurndownNode | undefined) => {
        const value = `${c?.getAttribute('align') ?? ''} ${c?.getAttribute('style') ?? ''}`;
        if (/center/.test(value)) return ':---:';
        if (/right/.test(value)) return '---:';
        if (/left/.test(value)) return ':---';
        return '---';
      };
      const line = (cells: string[]) =>
        `| ${[...cells, ...Array.from({ length: width - cells.length }, () => ' ')].join(' | ')} |`;
      const body = rows.slice(1).map((r) => line(cellsOf(r).map(cell)));
      return `\n\n${[
        line(header.map(cell)),
        `| ${Array.from({ length: width }, (_, i) => align(header[i])).join(' | ')} |`,
        ...body,
      ].join('\n')}\n\n`;
    },
  });

  service.addRule('iframe', {
    filter: (node) => ['IFRAME', 'VIDEO', 'AUDIO'].includes(node.nodeName),
    replacement: (_content, node) => {
      const src = absoluteUrl(node.getAttribute('src'));
      const youtube = src ? /youtube(?:-nocookie)?\.com\/embed\/([\w-]{11})/.exec(src) : null;
      if (youtube) return `\n\n@[youtube](${youtube[1]})\n\n`;
      if (src && !src.startsWith('#')) {
        warn('embed-link', '埋め込みの一部をプレーンなリンクに変換しました');
        return `\n\n<${src}>\n\n`;
      }
      warn('embed-dropped', '変換できない埋め込みを取り除きました');
      return '';
    },
  });

  service.addRule('preformatted', {
    filter: (node) =>
      isElement(node, 'PRE') && !node.parentNode?.classList.contains('code-block-container'),
    replacement: (_content, node) => codeBlock(node, null),
  });

  service.addRule('zennCodeBlock', {
    filter: (node) => hasClass(node, 'code-block-container'),
    replacement: (_content, node) => {
      const pre = node.querySelector('pre');
      if (!pre) return '';
      const fileName = text(node.querySelector('.code-block-filename')).trim() || null;
      return codeBlock(pre, fileName);
    },
  });

  service.addRule('katexBlock', {
    filter: (node) =>
      isElement(node, 'EQN') ||
      (isElement(node, 'SECTION') && hasClass(node, 'zenn-katex')) ||
      (isElement(node, 'EMBED-KATEX') && node.hasAttribute('display-mode')),
    replacement: (_content, node) => `\n\n$$\n${text(node).trim()}\n$$\n\n`,
  });

  service.addRule('katexInline', {
    filter: (node) => isElement(node, 'EMBED-KATEX') || isElement(node, 'EQ'),
    replacement: (_content, node) => {
      const tex = text(node).trim();
      return tex ? `$${tex}$` : '';
    },
  });

  service.addRule('hiddenLink', {
    // Zenn adds a hidden plain link after each embed.
    filter: (node) =>
      isElement(node, 'A') && /display\s*:\s*none/.test(node.getAttribute('style') ?? ''),
    replacement: () => '',
  });

  service.addRule('zennEmbed', {
    filter: (node) => hasClass(node, 'zenn-embedded') || hasClass(node, 'embed-block'),
    replacement: (_content, node) => {
      const cls = node.getAttribute('class') ?? '';
      const kind =
        /zenn-embedded-([a-z]+)/.exec(cls)?.[1] ??
        /embed-([a-z]+)/.exec(cls.replace('embed-block', ''))?.[1] ??
        '';
      const iframe = node.querySelector('iframe');
      const data = decodeData(iframe?.getAttribute('data-content') ?? null).trim();
      if (kind === 'mermaid' && data) {
        const fence = fenceFor(data);
        return `\n\n${fence}mermaid\n${data}\n${fence}\n\n`;
      }
      if (kind === 'youtube' || /youtube/.test(iframe?.getAttribute('src') ?? '')) {
        const id = /embed\/([\w-]{11})/.exec(iframe?.getAttribute('src') ?? '')?.[1];
        if (id) return `\n\n@[youtube](${id})\n\n`;
      }
      if (kind === 'html') {
        warn('embed-html', 'HTML の埋め込みは安全に変換できないため取り除きました');
        return '';
      }
      const url = isHttpUrl(data) ? data : absoluteUrl(iframe?.getAttribute('src') ?? null);
      if (url && isHttpUrl(url)) {
        if (EMBED_KINDS.has(kind)) return `\n\n@[${kind}](${url})\n\n`;
        warn('embed-link', '埋め込みの一部をプレーンなリンクに変換しました');
        return `\n\n<${url}>\n\n`;
      }
      warn('embed-dropped', '変換できない埋め込みを取り除きました');
      return '';
    },
  });

  service.addRule('message', {
    filter: (node) => isElement(node, 'ASIDE') && hasClass(node, 'msg'),
    replacement: (_content, node) => {
      const body = node.querySelector('.msg-content');
      const content = body ? inner(body) : '';
      const colons = colonsFor(content);
      return `\n\n${colons}message${hasClass(node, 'alert') ? ' alert' : ''}\n${content}\n${colons}\n\n`;
    },
  });

  service.addRule('details', {
    filter: 'details',
    replacement: (_content, node) => {
      const summary = Array.from(node.childNodes).find((c) => isElement(c, 'SUMMARY'));
      const title =
        text(summary ?? null)
          .replaceAll(/\s+/g, ' ')
          .trim() || '詳細';
      let body = node.querySelector('.details-content');
      if (!body) {
        const copy = node.cloneNode(true);
        Array.from(copy.childNodes)
          .find((c) => isElement(c, 'SUMMARY'))
          ?.remove();
        body = copy;
      }
      const content = inner(body);
      const colons = colonsFor(content);
      return `\n\n${colons}details ${title}\n${content}\n${colons}\n\n`;
    },
  });

  service.addRule('footnoteRef', {
    filter: (node) => isElement(node, 'SUP') && hasClass(node, 'footnote-ref'),
    replacement: (_content, node) => {
      const href = node.querySelector('a')?.getAttribute('href') ?? '';
      const label = /-(\d+)$/.exec(href)?.[1] ?? text(node).replaceAll(/[^\w]/g, '');
      return label ? `[^${label}]` : '';
    },
  });

  service.addRule('footnoteBackref', {
    filter: (node) => isElement(node, 'A') && hasClass(node, 'footnote-backref'),
    replacement: () => '',
  });

  service.addRule('footnotes', {
    filter: (node) => isElement(node, 'SECTION') && hasClass(node, 'footnotes'),
    replacement: (_content, node) => {
      const items = Array.from(node.querySelectorAll('li.footnote-item'));
      const lines = items.map((li, i) => {
        const label = /-(\d+)$/.exec(li.getAttribute('id') ?? '')?.[1] ?? String(i + 1);
        const body = inner(li).replaceAll('\n', '\n    ');
        return `[^${label}]: ${body}`;
      });
      return lines.length > 0 ? `\n\n${lines.join('\n')}\n\n` : '';
    },
  });

  service.addRule('headerAnchor', {
    filter: (node) => isElement(node, 'A') && hasClass(node, 'header-anchor-link'),
    replacement: () => '',
  });

  const body = document.body as unknown as TurndownNode;
  const markdown = service
    .turndown(body)
    .replaceAll(/^[ \t]+$/gm, '')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();
  return { markdown: `${markdown}\n`, warnings };
}
