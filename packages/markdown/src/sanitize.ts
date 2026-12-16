import xssDefault from 'xss';
import type * as XssModule from 'xss';
import type { SanitizeOptions } from './types.ts';

// xss is CommonJS and assigns most exports in a loop, so only the default import is reliable.
const xss = xssDefault as unknown as typeof XssModule;

const HEADING_ATTRS = ['id', 'class'];
const MATHML_ATTRS = [
  'class',
  'xmlns',
  'display',
  'encoding',
  'mathvariant',
  'mathcolor',
  'mathbackground',
  'mathsize',
  'stretchy',
  'fence',
  'separator',
  'lspace',
  'rspace',
  'minsize',
  'maxsize',
  'accent',
  'accentunder',
  'linethickness',
  'columnalign',
  'columnspacing',
  'columnlines',
  'rowalign',
  'rowspacing',
  'rowlines',
  'scriptlevel',
  'displaystyle',
  'width',
  'height',
  'depth',
  'voffset',
  'notation',
  'movablelimits',
  'symmetric',
  'largeop',
  'form',
  'href',
];
const MATHML_TAGS = [
  'math',
  'semantics',
  'annotation',
  'mrow',
  'mi',
  'mn',
  'mo',
  'ms',
  'mtext',
  'mspace',
  'msup',
  'msub',
  'msubsup',
  'mfrac',
  'msqrt',
  'mroot',
  'mover',
  'munder',
  'munderover',
  'mtable',
  'mtr',
  'mtd',
  'mlabeledtr',
  'mstyle',
  'mpadded',
  'mphantom',
  'menclose',
  'mmultiscripts',
  'mprescripts',
  'none',
];

function baseAllowList(): Record<string, string[]> {
  const list: Record<string, string[]> = {
    a: ['href', 'title', 'class', 'id', 'aria-hidden', 'rel', 'target'],
    p: [],
    br: [],
    hr: [],
    em: [],
    strong: [],
    s: [],
    del: [],
    sub: [],
    sup: ['class', 'id'],
    blockquote: [],
    ul: ['class'],
    ol: ['class', 'start'],
    li: ['class', 'id'],
    h1: HEADING_ATTRS,
    h2: HEADING_ATTRS,
    h3: HEADING_ATTRS,
    h4: HEADING_ATTRS,
    h5: HEADING_ATTRS,
    h6: HEADING_ATTRS,
    code: ['class', 'title'],
    pre: ['class', 'style'],
    span: ['class', 'style', 'aria-hidden', 'title', 'data-embed-type', 'data-url'],
    div: ['class'],
    aside: ['class'],
    section: ['class'],
    details: [],
    summary: [],
    table: [],
    thead: [],
    tbody: [],
    tr: [],
    th: ['style'],
    td: ['style'],
    img: ['src', 'alt', 'title', 'width', 'height', 'class', 'loading'],
    input: ['type', 'class', 'disabled', 'checked'],
    iframe: ['src', 'title', 'allow', 'allowfullscreen', 'loading', 'referrerpolicy'],
    svg: ['xmlns', 'width', 'height', 'viewbox', 'preserveaspectratio', 'style'],
    path: ['d'],
    line: ['x1', 'y1', 'x2', 'y2', 'stroke-width'],
  };
  for (const tag of MATHML_TAGS) list[tag] = MATHML_ATTRS;
  return list;
}

const STYLE_PROPS = new Set([
  'color',
  'background-color',
  'text-align',
  'vertical-align',
  'height',
  'width',
  'min-width',
  'max-width',
  'min-height',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'top',
  'bottom',
  'left',
  'right',
  'position',
  'display',
  'border-style',
  'border-color',
  'border-width',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'border-top',
  'border-bottom',
  'font-style',
  'font-weight',
  'font-size',
  'text-decoration',
]);
const UNSAFE_CSS_VALUE = /url\s*\(|expression|javascript:|@import|behavior|binding|[<>\\]/i;
const CUSTOM_PROP = /^--shiki-[a-z-]+$/;
const CUSTOM_PROP_VALUE = /^[#\w\s.,%()-]+$/;

export function sanitizeStyle(style: string): string {
  const out: string[] = [];
  for (const decl of style.split(';')) {
    const colon = decl.indexOf(':');
    if (colon < 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const value = decl.slice(colon + 1).trim();
    if (value === '' || UNSAFE_CSS_VALUE.test(value)) continue;
    if (CUSTOM_PROP.test(prop)) {
      if (CUSTOM_PROP_VALUE.test(value)) out.push(`${prop}:${value}`);
      continue;
    }
    if (!STYLE_PROPS.has(prop)) continue;
    if (prop === 'position' && !/^(relative|absolute)$/i.test(value)) continue;
    out.push(`${prop}:${value}`);
  }
  return out.join(';');
}

const URL_SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const SAFE_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);
const SAFE_DATA_IMAGE = /^data:image\/(png|gif|jpeg|webp|avif);/i;

/** Relative URLs and http(s)/mailto/tel are allowed; img src may also be a raster data: URL. */
export function safeUrl(tag: string, name: string, raw: string): string {
  const value = xss.friendlyAttrValue(raw).trim();
  // Browsers ignore control characters and spaces inside a scheme ("java\tscript:").
  const compact = Array.from(value)
    .filter((c) => c.charCodeAt(0) > 0x20 && c.charCodeAt(0) !== 0x7f)
    .join('');
  const scheme = URL_SCHEME.exec(compact)?.[1]?.toLowerCase();
  if (scheme && !SAFE_SCHEMES.has(scheme)) {
    if (!(tag === 'img' && name === 'src' && SAFE_DATA_IMAGE.test(compact))) return '';
  }
  return xss.escapeAttrValue(value);
}

const BODY_STRIP_TAGS = [
  'script',
  'style',
  'template',
  'noscript',
  'object',
  'embed',
  'textarea',
  'title',
];

const YOUTUBE_SRC = /^https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]+(\?start=\d+)?$/;

export interface SanitizeReport {
  html: string;
  removedTags: string[];
  removedAttrs: string[];
}

/** Allow-list based HTML sanitizer that runs anywhere (no DOM needed). */
export function sanitizeHtml(html: string, options: SanitizeOptions = {}): SanitizeReport {
  const allowList = baseAllowList();
  for (const [tag, attrs] of Object.entries(options.allowList ?? {})) {
    allowList[tag] = [...(allowList[tag] ?? []), ...attrs];
  }
  const iframePatterns = [YOUTUBE_SRC, ...(options.iframeSrcPatterns ?? [])];
  const removedTags: string[] = [];
  const removedAttrs: string[] = [];

  // Same as xss's own stripIgnoreTagBody, but every removed tag is recorded.
  const bodyStripper = xss.StripTagBody(BODY_STRIP_TAGS, () => '');
  const filter = new xss.FilterXSS({
    whiteList: allowList,
    css: false,
    allowCommentTag: false,
    onIgnoreTag(tag, tagHtml, opts) {
      if (!opts.isClosing) removedTags.push(tag);
      return bodyStripper.onIgnoreTag(tag, tagHtml, {
        position: opts.position ?? 0,
        isClosing: opts.isClosing ?? false,
      });
    },
    onIgnoreTagAttr(tag, name) {
      removedAttrs.push(`${tag}[${name}]`);
    },
    onTagAttr(tag, name, value) {
      if (tag === 'input' && name === 'type' && value !== 'checkbox') return '';
      if (tag === 'a' && name === 'target' && value !== '_blank') return '';
      if (tag === 'iframe' && name === 'src' && !iframePatterns.some((re) => re.test(value))) {
        removedAttrs.push('iframe[src]');
        return '';
      }
      return undefined;
    },
    safeAttrValue(tag, name, value, cssFilter) {
      if (name === 'style') return xss.escapeAttrValue(sanitizeStyle(xss.friendlyAttrValue(value)));
      if (name === 'href' || name === 'src') return safeUrl(tag, name, value);
      return xss.safeAttrValue(tag, name, value, cssFilter);
    },
  });

  return { html: bodyStripper.remove(filter.process(html)), removedTags, removedAttrs };
}

// ---- fence renderers (diagrams) ----

const SVG_PAINT = [
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-linejoin',
  'stroke-linecap',
  'opacity',
  'transform',
];
const SVG_TEXT = [
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
];
const SVG_MARKERS = ['marker-start', 'marker-mid', 'marker-end'];
const SVG_SHAPE = [...SVG_PAINT, ...SVG_MARKERS, 'class'];

function fenceAllowList(): Record<string, string[]> {
  return {
    figure: ['class'],
    figcaption: ['class'],
    div: ['class'],
    span: ['class'],
    svg: [
      'xmlns',
      'width',
      'height',
      'viewbox',
      'preserveaspectratio',
      'role',
      'aria-label',
      'class',
      ...SVG_PAINT,
      ...SVG_TEXT,
    ],
    g: [...SVG_SHAPE, ...SVG_TEXT],
    defs: [],
    title: [],
    desc: [],
    marker: [
      'id',
      'viewbox',
      'refx',
      'refy',
      'markerwidth',
      'markerheight',
      'markerunits',
      'orient',
      ...SVG_PAINT,
    ],
    path: ['d', ...SVG_SHAPE],
    rect: ['x', 'y', 'width', 'height', 'rx', 'ry', ...SVG_SHAPE],
    circle: ['cx', 'cy', 'r', ...SVG_SHAPE],
    ellipse: ['cx', 'cy', 'rx', 'ry', ...SVG_SHAPE],
    line: ['x1', 'y1', 'x2', 'y2', ...SVG_SHAPE],
    polyline: ['points', ...SVG_SHAPE],
    polygon: ['points', ...SVG_SHAPE],
    text: ['x', 'y', 'dx', 'dy', ...SVG_SHAPE, ...SVG_TEXT],
    tspan: ['x', 'y', 'dx', 'dy', ...SVG_SHAPE, ...SVG_TEXT],
  };
}

// Only references to elements of the same fragment (markers): never an external resource.
const URL_FUNCTION = /url\s*\(/i;
const LOCAL_REF = /^url\(#[\w-]+\)$/;
const UNSAFE_VALUE = /javascript:|data:|expression\s*\(|[<>]/i;
const FENCE_STRIP_TAGS = [
  'script',
  'style',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'template',
];

/**
 * Sanitizes the HTML a fence renderer produced: inline SVG drawing elements with presentation
 * attributes, no scripts, styles, event handlers, links or external references.
 */
export function sanitizeFenceHtml(html: string): string {
  const stripper = xss.StripTagBody(FENCE_STRIP_TAGS, () => '');
  const filter = new xss.FilterXSS({
    whiteList: fenceAllowList(),
    css: false,
    allowCommentTag: false,
    onIgnoreTag(tag, tagHtml, opts) {
      return stripper.onIgnoreTag(tag, tagHtml, {
        position: opts.position ?? 0,
        isClosing: opts.isClosing ?? false,
      });
    },
    safeAttrValue(_tag, _name, value) {
      const plain = xss.friendlyAttrValue(value).trim();
      if (URL_FUNCTION.test(plain)) return LOCAL_REF.test(plain) ? xss.escapeAttrValue(plain) : '';
      if (UNSAFE_VALUE.test(plain)) return '';
      return xss.escapeAttrValue(plain);
    },
  });
  return stripper.remove(filter.process(html));
}
