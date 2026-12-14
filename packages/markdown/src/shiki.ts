// Optional Shiki highlighter: shiki/core + the JavaScript regex engine (no WASM) and a
// fixed set of fine-grained languages, loaded on first use.
import { createHighlighterCore } from 'shiki/core';
import type { HighlighterCore, LanguageInput, ThemeInput, ThemedToken } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import type { CodeHighlighter } from './types.ts';

const LANGUAGES = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
} satisfies Record<string, () => Promise<{ default: LanguageInput }>>;

export type ShikiLanguage = keyof typeof LANGUAGES;

const ALIASES: Record<string, ShikiLanguage> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'tsx',
  react: 'tsx',
  bash: 'shellscript',
  sh: 'shellscript',
  shell: 'shellscript',
  zsh: 'shellscript',
  console: 'shellscript',
  md: 'markdown',
  yml: 'yaml',
  py: 'python',
  golang: 'go',
  rs: 'rust',
  jsonc: 'json',
  htm: 'html',
};

export const SUPPORTED_LANGUAGES: readonly string[] = [
  ...Object.keys(LANGUAGES),
  ...Object.keys(ALIASES),
];

export function resolveLanguage(lang: string): ShikiLanguage | null {
  const key = lang.toLowerCase();
  if (key in LANGUAGES) return key as ShikiLanguage;
  return ALIASES[key] ?? null;
}

export interface ShikiHighlighterOptions {
  /** Defaults to github-light / github-dark-dimmed. Colors are emitted as --shiki-light / --shiki-dark. */
  themes?: { light: ThemeInput; dark: ThemeInput };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function tokenStyle(token: ThemedToken): string {
  if (token.htmlStyle) {
    return Object.entries(token.htmlStyle)
      .map(([k, v]) => `${k}:${v}`)
      .join(';');
  }
  return token.color ? `color:${token.color}` : '';
}

export function createShikiHighlighter(options: ShikiHighlighterOptions = {}): CodeHighlighter {
  let core: Promise<HighlighterCore> | undefined;
  const loading = new Map<ShikiLanguage, Promise<void>>();

  const getCore = () =>
    (core ??= createHighlighterCore({
      themes: options.themes
        ? [options.themes.light, options.themes.dark]
        : [import('shiki/themes/github-light.mjs'), import('shiki/themes/github-dark-dimmed.mjs')],
      langs: [],
      engine: createJavaScriptRegexEngine(),
    }));

  const ensureLanguage = async (h: HighlighterCore, lang: ShikiLanguage) => {
    let p = loading.get(lang);
    if (!p) {
      p = LANGUAGES[lang]().then((m) => h.loadLanguage(m.default));
      loading.set(lang, p);
    }
    await p;
  };

  return {
    async highlight(code, lang) {
      const resolved = resolveLanguage(lang);
      if (!resolved) return null;
      const h = await getCore();
      await ensureLanguage(h, resolved);
      const [light, dark] = h.getLoadedThemes();
      const result = h.codeToTokens(code, {
        lang: resolved,
        themes: { light: light!, dark: dark! },
        defaultColor: false,
        tokenizeMaxLineLength: 2000,
      });
      return result.tokens.map((line) =>
        line
          .map((token) => {
            const style = tokenStyle(token);
            const content = escapeHtml(token.content);
            return style ? `<span style="${escapeHtml(style)}">${content}</span>` : content;
          })
          .join(''),
      );
    },
  };
}

let shared: CodeHighlighter | undefined;

/** A shared highlighter with the default themes. */
export function getShikiHighlighter(): CodeHighlighter {
  return (shared ??= createShikiHighlighter());
}
