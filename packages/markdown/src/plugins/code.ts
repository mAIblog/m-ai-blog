// Code fences with Zenn style info strings: "js:path/to/file.js", "diff js:file.js", "js diff".
import type { MarkdownIt, Token } from 'markdown-it';
import type { CodeHighlighter, RenderEnv } from '../types.ts';
import { pushWarning } from '../types.ts';

export interface FenceInfo {
  lang: string;
  fileName?: string;
  diff: boolean;
}

const PLAIN_LANGS = new Set(['', 'text', 'txt', 'plain', 'plaintext']);

export function parseFenceInfo(info: string): FenceInfo {
  const str = info.trim();
  if (str === '') return { lang: '', diff: false };
  const sep = str.indexOf(':');
  const langPart = sep > -1 ? str.slice(0, sep) : str;
  const fileName = sep > -1 ? str.slice(sep + 1).trim() || undefined : undefined;
  const words = langPart.split(/\s+/).filter(Boolean);
  const diff = words.includes('diff');
  const lang = (diff ? words.find((w) => w !== 'diff') : words[0]) ?? '';
  return { lang: lang.toLowerCase(), fileName, diff };
}

type DiffMark = 'add' | 'remove' | 'context' | null;

const DIFF_PREFIX: Record<string, DiffMark> = {
  '+': 'add',
  '>': 'add',
  '-': 'remove',
  '<': 'remove',
  ' ': 'context',
};

export interface PreparedCode {
  /** Code with diff prefixes removed, as given to the highlighter. */
  code: string;
  lines: string[];
  marks: DiffMark[];
  prefixes: string[];
}

export function prepareCode(content: string, diff: boolean): PreparedCode {
  const lines = content.replace(/\r?\n$/, '').split(/\r?\n/);
  const marks: DiffMark[] = [];
  const prefixes: string[] = [];
  const stripped = lines.map((line) => {
    const first = line.charAt(0);
    const mark = diff ? (DIFF_PREFIX[first] ?? null) : null;
    marks.push(mark);
    prefixes.push(mark ? first : '');
    return mark ? line.slice(1) : line;
  });
  return { code: stripped.join('\n'), lines: stripped, marks, prefixes };
}

interface HighlightMeta {
  highlighted?: string[];
}

/** Runs the (async) highlighter over every fence before the synchronous render pass. */
export async function highlightFences(
  tokens: Token[],
  highlighter: CodeHighlighter | undefined,
  env: RenderEnv,
): Promise<void> {
  if (!highlighter) return;
  const jobs: Promise<void>[] = [];
  const visit = (list: Token[]) => {
    for (const token of list) {
      if (token.type === 'fence') {
        const info = parseFenceInfo(token.info);
        if (PLAIN_LANGS.has(info.lang)) continue;
        const prepared = prepareCode(token.content, info.diff);
        jobs.push(
          highlighter.highlight(prepared.code, info.lang).then(
            (lines) => {
              if (lines && lines.length === prepared.lines.length) {
                token.meta = {
                  ...(token.meta as object),
                  highlighted: lines,
                } satisfies HighlightMeta;
              } else if (!lines) {
                pushWarning(
                  env,
                  {
                    code: 'code-lang-unsupported',
                    message: `言語 "${info.lang}" はハイライトに対応していません`,
                  },
                  token.map,
                );
              }
            },
            (error: unknown) => {
              pushWarning(
                env,
                {
                  code: 'code-lang-unsupported',
                  message: `"${info.lang}" のハイライトに失敗しました: ${error instanceof Error ? error.message : String(error)}`,
                },
                token.map,
              );
            },
          ),
        );
      }
      if (token.children) visit(token.children);
    }
  };
  visit(tokens);
  await Promise.all(jobs);
}

const LANG_CLASS_RE = /[^\w+#-]/g;

export function codePlugin(md: MarkdownIt): void {
  const escape = md.utils.escapeHtml;
  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx]!;
    const info = parseFenceInfo(token.info);
    const prepared = prepareCode(token.content, info.diff);
    const highlighted = (token.meta as HighlightMeta | null)?.highlighted;
    const body = prepared.lines
      .map((line, i) => {
        const mark = prepared.marks[i];
        const classes = mark === 'add' || mark === 'remove' ? `line diff ${mark}` : 'line';
        const prefix = mark
          ? `<span class="diff-prefix">${escape(prepared.prefixes[i] ?? '')}</span>`
          : '';
        return `<span class="${classes}">${prefix}${highlighted?.[i] ?? escape(line)}</span>`;
      })
      .join('\n');
    const lang = info.lang.replace(LANG_CLASS_RE, '');
    const codeClass = lang ? ` class="language-${lang}"` : '';
    const preClass = ['code-block', highlighted ? 'shiki' : '', info.diff ? 'has-diff' : '']
      .filter(Boolean)
      .join(' ');
    const fileName = info.fileName
      ? `<div class="code-block-filename-container"><span class="code-block-filename">${escape(info.fileName)}</span></div>`
      : '';
    return `<div class="code-block-container">${fileName}<pre class="${preClass}"><code${codeClass}>${body}</code></pre></div>\n`;
  };
}
