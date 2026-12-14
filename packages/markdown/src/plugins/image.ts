// Image size syntax "![alt](url =250x)" / "=250x100" / "=x100".
// Ported from zenn-markdown-html (MIT, https://github.com/zenn-dev/zenn-editor),
// itself based on markdown-it-imsize (MIT).
import type { MarkdownIt, StateInline, Token } from 'markdown-it';

const SPACE = 0x20;
const NEWLINE = 0x0a;

function isSpace(code: number): boolean {
  return code === SPACE || code === NEWLINE;
}

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function parseNumber(str: string, pos: number, max: number): { pos: number; value: string } {
  const start = pos;
  while (pos < max && (isDigit(str.charCodeAt(pos)) || str.charCodeAt(pos) === 0x25) /* % */) pos++;
  return { pos, value: str.slice(start, pos) };
}

function parseImageSize(
  str: string,
  pos: number,
  max: number,
): { ok: false } | { ok: true; pos: number; width: string; height: string } {
  if (pos >= max || str.charCodeAt(pos) !== 0x3d /* = */) return { ok: false };
  pos++;
  const first = str.charCodeAt(pos);
  if (first !== 0x78 /* x */ && !isDigit(first)) return { ok: false };
  const width = parseNumber(str, pos, max);
  pos = width.pos;
  if (str.charCodeAt(pos) !== 0x78 /* x */) return { ok: false };
  const height = parseNumber(str, pos + 1, max);
  return { ok: true, pos: height.pos, width: width.value, height: height.value };
}

function imageWithSize(md: MarkdownIt) {
  return (state: StateInline, silent: boolean): boolean => {
    const oldPos = state.pos;
    const max = state.posMax;
    const src = state.src;
    if (
      src.charCodeAt(state.pos) !== 0x21 /* ! */ ||
      src.charCodeAt(state.pos + 1) !== 0x5b /* [ */
    )
      return false;

    const labelStart = state.pos + 2;
    const labelEnd = md.helpers.parseLinkLabel(state, state.pos + 1, false);
    if (labelEnd < 0) return false;

    let pos = labelEnd + 1;
    let href = '';
    let title = '';
    let width = '';
    let height = '';

    if (pos < max && src.charCodeAt(pos) === 0x28 /* ( */) {
      pos++;
      while (pos < max && isSpace(src.charCodeAt(pos))) pos++;
      if (pos >= max) return false;

      const dest = md.helpers.parseLinkDestination(src, pos, max);
      if (dest.ok) {
        href = state.md.normalizeLink(dest.str);
        if (state.md.validateLink(href)) pos = dest.pos;
        else href = '';
      }

      const beforeTitle = pos;
      while (pos < max && isSpace(src.charCodeAt(pos))) pos++;
      const t = md.helpers.parseLinkTitle(src, pos, max);
      if (pos < max && beforeTitle !== pos && t.ok) {
        title = t.str;
        pos = t.pos;
        while (pos < max && isSpace(src.charCodeAt(pos))) pos++;
      }

      if (pos > 0 && src.charCodeAt(pos - 1) === SPACE) {
        const size = parseImageSize(src, pos, max);
        if (size.ok) {
          width = size.width;
          height = size.height;
          pos = size.pos;
          while (pos < max && isSpace(src.charCodeAt(pos))) pos++;
        }
      }

      if (pos >= max || src.charCodeAt(pos) !== 0x29 /* ) */) {
        state.pos = oldPos;
        return false;
      }
      pos++;
    } else {
      // reference style: ![alt][label]
      const references = (
        state.env as { references?: Record<string, { href: string; title: string }> }
      ).references;
      if (!references) return false;
      while (pos < max && isSpace(src.charCodeAt(pos))) pos++;
      let label = '';
      if (pos < max && src.charCodeAt(pos) === 0x5b /* [ */) {
        const start = pos + 1;
        pos = md.helpers.parseLinkLabel(state, pos);
        if (pos >= 0) label = src.slice(start, pos++);
        else pos = labelEnd + 1;
      } else {
        pos = labelEnd + 1;
      }
      if (!label) label = src.slice(labelStart, labelEnd);
      const ref = references[md.utils.normalizeReference(label)];
      if (!ref) {
        state.pos = oldPos;
        return false;
      }
      href = ref.href;
      title = ref.title;
    }

    if (!silent) {
      const children: Token[] = [];
      state.md.inline.parse(src.slice(labelStart, labelEnd), state.md, state.env, children);
      const token = state.push('image', 'img', 0);
      const attrs: [string, string][] = [
        ['src', href],
        ['alt', ''],
      ];
      if (title) attrs.push(['title', title]);
      if (width) attrs.push(['width', width]);
      if (height) attrs.push(['height', height]);
      token.attrs = attrs;
      token.children = children;
      token.content = src.slice(labelStart, labelEnd);
    }
    state.pos = pos;
    state.posMax = max;
    return true;
  };
}

export function imagePlugin(md: MarkdownIt): void {
  md.inline.ruler.at('image', imageWithSize(md));
  const fallback = md.renderer.rules.image;
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx]!;
    token.attrJoin('class', 'md-img');
    token.attrSet('loading', 'lazy');
    return fallback
      ? fallback(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options);
  };
}
