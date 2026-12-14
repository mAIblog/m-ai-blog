// "$...$" inline math and "$$...$$" display math, rendered to HTML with KaTeX at render time.
// Tokenizer rules ported from zenn-markdown-html (MIT), forked from markdown-it-texmath (MIT).
import katex from 'katex';
import type { MarkdownIt, StateBlock, StateInline, Token } from 'markdown-it';
import { pushWarning } from '../types.ts';

type EdgeCheck = (str: string, pos: number) => boolean;

// No backslash or digit right before the opening "$".
const pre: EdgeCheck = (str, beg) => {
  if (beg === 0) return true;
  const prv = str.charCodeAt(beg - 1);
  return prv !== 0x5c && (prv < 0x30 || prv > 0x39);
};
// No digit right after the closing "$".
const post: EdgeCheck = (str, end) => {
  const nxt = str.charCodeAt(end + 1);
  return Number.isNaN(nxt) || nxt < 0x30 || nxt > 0x39;
};

interface Rule {
  name: string;
  rex: RegExp;
  tag: string;
  pre?: EdgeCheck;
  post?: EdgeCheck;
}

const inlineRules: Rule[] = [
  {
    name: 'math_inline_double',
    rex: /\${2}((?:\\\S|[^\s\\$])|(?:(?:\\\S|[^\s\\$])(?!.*\]\(http)(?:\\.|[^\\$\n\r])*?(?:\\\S|[^\s\\$])))\${2}/gy,
    tag: '$$',
    pre,
    post,
  },
  {
    name: 'math_inline',
    rex: /\$((?:\\\S|[^\s\\$])|(?:(?:\\\S|[^\s\\$])(?![^$]*\]\(http.*)(?:\\.|[^\\$\n\r])*?(?:\\\S|[^\s\\$])))\$/gy,
    tag: '$',
    pre,
    post,
  },
];

const blockRules: Rule[] = [
  {
    name: 'math_block_eqno',
    rex: /\${2}((?:\\[\s\S]|[^$\\])+?)\${2}\s*?\(([^)\s]+?)\)/gmy,
    tag: '$$',
  },
  { name: 'math_block', rex: /\${2}((?:\\[\s\S]|[^$\\])+?)\${2}/gmy, tag: '$$' },
];

function matchAt(rule: Rule, str: string, pos: number): RegExpExecArray | null {
  rule.rex.lastIndex = pos;
  if (!str.startsWith(rule.tag, pos) || (rule.pre && !rule.pre(str, pos))) return null;
  const match = rule.rex.exec(str);
  if (!match || pos >= rule.rex.lastIndex) return null;
  if (rule.post && !rule.post(str, rule.rex.lastIndex - 1)) return null;
  return match;
}

function inlineTokenizer(rule: Rule) {
  return (state: StateInline, silent: boolean): boolean => {
    const match = matchAt(rule, state.src, state.pos);
    if (!match) return false;
    if (!silent) {
      const token = state.push(rule.name, 'math', 0);
      token.content = match[1] ?? '';
      token.markup = rule.tag;
    }
    state.pos = rule.rex.lastIndex;
    return true;
  };
}

function blockTokenizer(rule: Rule) {
  return (state: StateBlock, begLine: number, endLine: number, silent: boolean): boolean => {
    const pos = state.bMarks[begLine]! + state.tShift[begLine]!;
    const match = matchAt(rule, state.src, pos);
    if (!match) return false;
    if (silent) return true;

    const endpos = rule.rex.lastIndex - 1;
    let curline = begLine;
    for (; curline < endLine; curline++) {
      if (
        endpos >= state.bMarks[curline]! + state.tShift[curline]! &&
        endpos <= state.eMarks[curline]!
      )
        break;
    }
    let content = match[1] ?? '';
    if (state.parentType === 'blockquote') {
      content = content.replace(/(?:^|(?=\n))[\s>]+/gm, (run) => {
        const last = run.lastIndexOf('>');
        return last === -1 ? run : run.slice(last + 1);
      });
    }
    const token = state.push(rule.name, 'math', 0);
    token.block = true;
    token.markup = rule.tag;
    token.content = content;
    token.info = rule.name === 'math_block_eqno' ? (match[2] ?? '') : '';
    token.map = [begLine, curline + 1];
    state.line = curline + 1;
    return true;
  };
}

function renderTex(tex: string, displayMode: boolean): { html: string } | { error: string } {
  try {
    return {
      html: katex.renderToString(tex, {
        displayMode,
        throwOnError: true,
        output: 'htmlAndMathml',
        trust: false,
        strict: 'ignore',
        maxSize: 100,
        maxExpand: 1000,
      }),
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function renderMathToken(
  md: MarkdownIt,
  token: Token,
  env: unknown,
  map: [number, number] | null,
): string {
  const display = token.type !== 'math_inline';
  const result = renderTex(token.content, display);
  let body: string;
  if ('html' in result) {
    body = result.html;
  } else {
    pushWarning(env, { code: 'math-error', message: `数式を解釈できません: ${result.error}` }, map);
    body = `<code class="math-error" title="${md.utils.escapeHtml(result.error)}">${md.utils.escapeHtml(token.content)}</code>`;
  }
  switch (token.type) {
    case 'math_inline':
      return `<span class="math math-inline">${body}</span>`;
    case 'math_inline_double':
      return `<span class="math math-display">${body}</span>`;
    case 'math_block_eqno':
      return `<div class="math math-display math-eqno">${body}<span class="math-eqno-label">(${md.utils.escapeHtml(token.info)})</span></div>\n`;
    default:
      return `<div class="math math-display">${body}</div>\n`;
  }
}

const MATH_TYPES = new Set([...inlineRules, ...blockRules].map((r) => r.name));

export function mathPlugin(md: MarkdownIt): void {
  for (const rule of inlineRules)
    md.inline.ruler.before('escape', rule.name, inlineTokenizer(rule));
  for (const rule of blockRules) {
    md.block.ruler.before('fence', rule.name, blockTokenizer(rule), {
      alt: ['paragraph', 'reference', 'blockquote', 'list'],
    });
  }

  // Render in a core rule so inline formulas can report the source line of their paragraph.
  md.core.ruler.push('math_render', (state) => {
    for (const token of state.tokens) {
      if (MATH_TYPES.has(token.type)) {
        token.meta = { html: renderMathToken(md, token, state.env, token.map) };
      } else if (token.type === 'inline' && token.children) {
        for (const child of token.children) {
          if (MATH_TYPES.has(child.type))
            child.meta = { html: renderMathToken(md, child, state.env, token.map) };
        }
      }
    }
    return true;
  });

  for (const name of MATH_TYPES) {
    md.renderer.rules[name] = (tokens, idx, _options, env) => {
      const token = tokens[idx]!;
      const html = (token.meta as { html?: string } | null)?.html;
      return html ?? renderMathToken(md, token, env, token.map);
    };
  }
}
