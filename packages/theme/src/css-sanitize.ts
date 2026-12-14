import { ThemeError } from './errors.ts';

// A small CSS parser/serializer for untrusted theme.css. The input is parsed into a tree,
// every piece is validated, and the tree is re-serialized inside `@layer theme { ... }`,
// so the output structure is always ours (no way to close the layer or the <style>).

type CssNode =
  | { type: 'decl'; prop: string; value: string }
  | { type: 'rule'; selector: string; children: CssNode[] }
  | { type: 'at'; name: string; prelude: string; children: CssNode[] | null };

export interface SanitizeCssOptions {
  /**
   * Maps a url()/@import reference (relative to `fromPath`) to a declared asset path such as
   * "assets/bg.png", or null when it is not allowed.
   */
  resolveAsset?: (ref: string, fromPath: string) => string | null;
  /** Source of a declared CSS asset, inlined for `@import`. */
  loadCss?: (assetPath: string) => string | null;
  /** Layer that wraps the output. Default "theme". */
  layer?: string;
  /** Max input length in characters. Default 100_000. */
  maxLength?: number;
}

export interface SanitizeCssResult {
  css: string;
  warnings: string[];
}

/** Scheme used for asset URLs in sanitized output; rebased with `rebaseAssetUrls`. */
export const ASSET_URL_SCHEME = 'theme-asset:';

const MAX_DEPTH = 12;
const MAX_NODES = 5000;
const MAX_IMPORT_DEPTH = 3;
const REPLACEMENT_CHAR = String.fromCodePoint(0xfffd);

const ALLOWED_BLOCK_AT_RULES = new Set([
  'media',
  'supports',
  'container',
  'layer',
  'font-face',
  'keyframes',
  '-webkit-keyframes',
  'starting-style',
]);

const FORBIDDEN_PROPS = new Set(['behavior', '-ms-behavior', '-moz-binding']);

const FORBIDDEN_PATTERNS: Array<[RegExp, string]> = [
  [/</, '"<"'],
  [/expression\s*\(/, 'expression()'],
  [/javascript\s*:/, 'javascript:'],
  [/vbscript\s*:/, 'vbscript:'],
  [/-moz-binding/, '-moz-binding'],
  [/(?:^|[^-\w])behavior\s*:/, 'behavior'],
  [/@import/, '@import'],
  [/image-set\s*\(/, 'image-set()'],
  [/(?:^|[^-\w])(?:src|image|element|cross-fade)\s*\(/, 'resource function'],
];

const decodeEscapes = (s: string): string =>
  s.replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([\s\S])/g, (_, hex: string, ch: string) => {
    if (hex) {
      const cp = Number.parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)
        ? String.fromCodePoint(cp)
        : REPLACEMENT_CHAR;
    }
    return ch === '\n' ? '' : ch;
  });

/** Removes comments and CDO/CDC while keeping strings intact. */
function stripComments(src: string): string {
  let out = '';
  for (let i = 0; i < src.length;) {
    const ch = src[i]!;
    if (ch === '\\') {
      out += src.slice(i, i + 2);
      i += 2;
    } else if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== ch && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      out += ' ';
      i = end === -1 ? src.length : end + 2;
    } else if (src.startsWith('<!--', i)) {
      i += 4;
    } else if (src.startsWith('-->', i)) {
      i += 3;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

interface Segment {
  text: string;
  stop: ';' | '{' | '}' | 'eof';
  /** Balanced parens/brackets and terminated strings. */
  wellFormed: boolean;
}

class Parser {
  #i = 0;
  #nodes = 0;
  readonly #src: string;

  constructor(src: string) {
    this.#src = src;
  }

  parse(): CssNode[] {
    return this.#list(0);
  }

  #list(depth: number): CssNode[] {
    const out: CssNode[] = [];
    const src = this.#src;
    while (this.#i < src.length) {
      while (this.#i < src.length && /\s/.test(src[this.#i]!)) this.#i++;
      if (this.#i >= src.length) break;
      if (src[this.#i] === '}') {
        this.#i++;
        if (depth > 0) return out;
        continue;
      }
      if (++this.#nodes > MAX_NODES) {
        throw new ThemeError('css_too_large', 'theme.css has too many rules');
      }
      const seg = this.#segment();
      if (seg.stop === '{') {
        this.#i++;
        const children = this.#list(depth + 1);
        if (depth >= MAX_DEPTH || !seg.wellFormed) continue;
        const header = seg.text.trim();
        if (header.startsWith('@')) {
          const m = /^@([-\w]+)\s*([\s\S]*)$/.exec(header);
          if (m) out.push({ type: 'at', name: m[1]!, prelude: m[2]!.trim(), children });
          else out.push({ type: 'at', name: '', prelude: header, children });
        } else {
          out.push({ type: 'rule', selector: header, children });
        }
      } else {
        if (seg.stop === ';') this.#i++;
        const text = seg.text.trim();
        if (!text || !seg.wellFormed) continue;
        if (text.startsWith('@')) {
          const m = /^@([-\w]+)\s*([\s\S]*)$/.exec(text);
          out.push({
            type: 'at',
            name: m?.[1] ?? '',
            prelude: (m?.[2] ?? text).trim(),
            children: null,
          });
          continue;
        }
        const colon = text.indexOf(':');
        if (colon <= 0) continue;
        out.push({
          type: 'decl',
          prop: text.slice(0, colon).trim(),
          value: text.slice(colon + 1).trim(),
        });
      }
    }
    return out;
  }

  /** Reads up to the next ; { } outside strings and escapes. */
  #segment(): Segment {
    const src = this.#src;
    const start = this.#i;
    const stack: string[] = [];
    let wellFormed = true;
    while (this.#i < src.length) {
      const ch = src[this.#i]!;
      if (ch === '\\') {
        if (this.#i + 1 >= src.length) wellFormed = false;
        this.#i += 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        let j = this.#i + 1;
        while (j < src.length && src[j] !== ch && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
        if (src[j] !== ch) wellFormed = false;
        this.#i = Math.min(j + 1, src.length);
        continue;
      }
      if (ch === '(' || ch === '[') stack.push(ch === '(' ? ')' : ']');
      else if (ch === ')' || ch === ']') {
        if (stack.pop() !== ch) wellFormed = false;
      } else if (ch === '{' || ch === '}' || (ch === ';' && stack.length === 0)) {
        if (stack.length > 0) wellFormed = false;
        return { text: src.slice(start, this.#i), stop: ch, wellFormed };
      }
      this.#i++;
    }
    if (stack.length > 0) wellFormed = false;
    return { text: src.slice(start), stop: 'eof', wellFormed };
  }
}

const URL_FN = /url\(\s*(?:"([^"\\\n]*)"|'([^'\\\n]*)'|([^\s"'()\\]*))\s*\)/gi;

interface Ctx {
  opts: SanitizeCssOptions;
  warnings: string[];
  fromPath: string;
  importDepth: number;
}

function forbiddenIn(raw: string): string | null {
  const decoded = decodeEscapes(raw).toLowerCase();
  for (const [re, label] of FORBIDDEN_PATTERNS) if (re.test(decoded)) return label;
  // An escaped "url(" would slip past the url() rewrite below.
  if (decoded.split('url(').length !== raw.toLowerCase().split('url(').length) {
    return 'escaped url()';
  }
  return null;
}

/** Rewrites url() to declared assets; null when the text must be dropped. */
function rewriteUrls(value: string, ctx: Ctx): string | null {
  let ok = true;
  const out = value.replace(URL_FN, (_m, dq?: string, sq?: string, bare?: string) => {
    const ref = (dq ?? sq ?? bare ?? '').trim();
    const asset = ctx.opts.resolveAsset?.(ref, ctx.fromPath) ?? null;
    if (!asset) {
      ok = false;
      ctx.warnings.push(`url(${ref.slice(0, 80)}) is not a declared asset`);
      return '';
    }
    return `url("${ASSET_URL_SCHEME}${asset}")`;
  });
  if (!ok) return null;
  // Any url( left over was not in a form we understand.
  if (/url\s*\(/i.test(out.replace(/url\("theme-asset:[^"]*"\)/g, ''))) {
    ctx.warnings.push('dropped malformed url()');
    return null;
  }
  return out;
}

const hasUrl = (text: string): boolean => /url\s*\(/i.test(text);

function sanitizeNodes(nodes: CssNode[], ctx: Ctx, imports: CssNode[]): CssNode[] {
  const out: CssNode[] = [];
  for (const node of nodes) {
    if (node.type === 'decl') {
      const prop = node.prop.toLowerCase();
      if (!/^(?:--[\w-]+|-?[a-z][a-z0-9-]*)$/.test(prop) || FORBIDDEN_PROPS.has(prop)) {
        ctx.warnings.push(`dropped property ${node.prop.slice(0, 40)}`);
        continue;
      }
      const bad = forbiddenIn(node.value);
      if (bad) {
        ctx.warnings.push(`dropped ${prop}: contains ${bad}`);
        continue;
      }
      const value = rewriteUrls(node.value, ctx);
      if (value === null) continue;
      out.push({ type: 'decl', prop: node.prop, value });
    } else if (node.type === 'rule') {
      const bad = forbiddenIn(node.selector) ?? (hasUrl(node.selector) ? 'url()' : null);
      if (bad || node.selector.startsWith('--')) {
        ctx.warnings.push(`dropped rule: selector contains ${bad ?? 'custom property'}`);
        continue;
      }
      const children = sanitizeNodes(node.children, ctx, imports);
      if (children.length > 0) out.push({ ...node, children });
    } else {
      const name = node.name.toLowerCase();
      if (name === 'import' && node.children === null) {
        imports.push(...inlineImport(node.prelude, ctx));
        continue;
      }
      const bad = forbiddenIn(node.prelude) ?? (hasUrl(node.prelude) ? 'url()' : null);
      if (bad || !/^-?[a-z][a-z-]*$/.test(name)) {
        ctx.warnings.push(`dropped @${name.slice(0, 30)}: contains ${bad ?? 'invalid name'}`);
        continue;
      }
      if (node.children === null) {
        // Only layer ordering statements are meaningful inside the theme layer.
        if (name === 'layer' && /^[\w-]+(?:\s*,\s*[\w-]+)*$/.test(node.prelude)) out.push(node);
        else ctx.warnings.push(`dropped @${name.slice(0, 30)} statement`);
        continue;
      }
      if (!ALLOWED_BLOCK_AT_RULES.has(name)) {
        ctx.warnings.push(`dropped @${name.slice(0, 30)} block`);
        continue;
      }
      const children = sanitizeNodes(node.children, ctx, imports);
      if (children.length > 0) out.push({ ...node, name, children });
    }
  }
  return out;
}

const IMPORT_PRELUDE =
  /^(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"'()]*))\s*\)|"([^"]*)"|'([^']*)')\s*([\s\S]*)$/i;

/** @import of a declared CSS asset is inlined (sanitized the same way); anything else is dropped. */
function inlineImport(prelude: string, ctx: Ctx): CssNode[] {
  const m = IMPORT_PRELUDE.exec(prelude);
  const ref = m ? (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim() : '';
  const asset = ref ? (ctx.opts.resolveAsset?.(ref, ctx.fromPath) ?? null) : null;
  const source = asset?.endsWith('.css') ? ctx.opts.loadCss?.(asset) : null;
  if (!asset || source == null || ctx.importDepth >= MAX_IMPORT_DEPTH) {
    ctx.warnings.push(`dropped @import ${prelude.slice(0, 80)}`);
    return [];
  }
  const media = (m?.[6] ?? '').trim();
  const nested: Ctx = { ...ctx, fromPath: asset, importDepth: ctx.importDepth + 1 };
  const imports: CssNode[] = [];
  const children = sanitizeNodes(new Parser(stripComments(source)).parse(), nested, imports);
  const all = [...imports, ...children];
  if (!media) return all;
  if (forbiddenIn(media) || hasUrl(media) || /^(?:layer|supports)\b/i.test(media)) {
    ctx.warnings.push('dropped the condition of @import');
    return all;
  }
  return [{ type: 'at', name: 'media', prelude: media, children: all }];
}

function serialize(nodes: CssNode[], indent: string): string {
  return nodes
    .map((node) => {
      if (node.type === 'decl') return `${indent}${node.prop}: ${node.value};`;
      const head =
        node.type === 'rule'
          ? node.selector
          : `@${node.name}${node.prelude ? ` ${node.prelude}` : ''}`;
      if (node.type === 'at' && node.children === null) return `${indent}${head};`;
      const children = node.children ?? [];
      return `${indent}${head} {\n${serialize(children, indent + '  ')}\n${indent}}`;
    })
    .join('\n');
}

/** Normalizes a reference relative to `fromPath` into a theme-root path (no "..", no scheme). */
export function resolveRelativePath(ref: string, fromPath: string): string | null {
  if (!ref || /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//') || ref.startsWith('/')) {
    return null;
  }
  const clean = ref.split(/[?#]/)[0]!;
  const parts = fromPath.split('/').slice(0, -1);
  for (const part of clean.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/');
}

export function sanitizeThemeCss(css: string, opts: SanitizeCssOptions = {}): SanitizeCssResult {
  const max = opts.maxLength ?? 100_000;
  if (css.length > max) {
    throw new ThemeError('css_too_large', `theme.css must be at most ${max} characters`);
  }
  const layer = opts.layer ?? 'theme';
  if (!/^[a-z][\w-]*$/i.test(layer)) throw new Error('invalid layer name');
  const ctx: Ctx = { opts, warnings: [], fromPath: 'theme.css', importDepth: 0 };
  const imports: CssNode[] = [];
  const nodes = sanitizeNodes(new Parser(stripComments(css)).parse(), ctx, imports);
  const all = [...imports, ...nodes];
  return {
    css: all.length === 0 ? '' : `@layer ${layer} {\n${serialize(all, '  ')}\n}\n`,
    warnings: ctx.warnings,
  };
}

/** Replaces sanitized asset references with real URLs. */
export function rebaseAssetUrls(css: string, assetUrl: (path: string) => string): string {
  return css.replace(/url\("theme-asset:([^"]*)"\)/g, (_m, path: string) => {
    const url = assetUrl(path).replace(/["\\\n<]/g, '');
    return `url("${url}")`;
  });
}
