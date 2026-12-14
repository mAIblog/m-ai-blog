// "@[card](url)", "@[youtube](id)" and bare URLs on their own line (link cards).
// Link cards are placeholders only: the URL is kept in data attributes and OGP is fetched elsewhere.
import type { MarkdownIt, StateBlock, StateCore, Token } from 'markdown-it';
import { pushWarning } from '../types.ts';
import { EXTERNAL_REL } from './link-attributes.ts';

/** Embed names known to Zenn. Only card and youtube are rendered; the rest fall back to a link. */
const ZENN_EMBEDS = new Set([
  'card',
  'youtube',
  'tweet',
  'gist',
  'github',
  'codepen',
  'codesandbox',
  'stackblitz',
  'jsfiddle',
  'slideshare',
  'speakerdeck',
  'docswell',
  'figma',
  'blueprintue',
  'audio',
  'video',
]);

const EMBED_LINE_RE = /^@\[([\w-]+)\]\((.+)\)\s*$/;
const YOUTUBE_ID_RE = /^[\w-]{11}$/;
const MAX_START_SECONDS = 48 * 60 * 60;

export function isHttpUrl(str: string): boolean {
  try {
    const url = new URL(str);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function parseYoutubeTime(t: string | null): number {
  if (!t) return 0;
  if (/^\d+s?$/.test(t)) return Number.parseInt(t, 10);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  if (!m || t === '') return 0;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

export function parseYoutube(arg: string): { videoId: string; start: number } | null {
  if (YOUTUBE_ID_RE.test(arg)) return { videoId: arg, start: 0 };
  if (!isHttpUrl(arg)) return null;
  const url = new URL(arg);
  const host = url.hostname.replace(/^(www|m)\./, '');
  let videoId: string | null = null;
  if (host === 'youtu.be') videoId = url.pathname.split('/')[1] ?? null;
  else if (host === 'youtube.com' && url.pathname === '/watch') videoId = url.searchParams.get('v');
  if (!videoId || !YOUTUBE_ID_RE.test(videoId)) return null;
  return {
    videoId,
    start: Math.min(parseYoutubeTime(url.searchParams.get('t')), MAX_START_SECONDS),
  };
}

function isYoutubeUrl(url: string): boolean {
  return !YOUTUBE_ID_RE.test(url) && parseYoutube(url) !== null;
}

export function createEmbedRenderer(md: MarkdownIt) {
  const escape = md.utils.escapeHtml;

  const card = (url: string) =>
    `<span class="embed-block embed-card" data-embed-type="card" data-url="${escape(url)}"><a href="${escape(url)}" class="embed-card-link" target="_blank" rel="${EXTERNAL_REL}">${escape(url)}</a></span>`;

  const youtube = (videoId: string, start: number) =>
    `<span class="embed-block embed-youtube"><iframe src="https://www.youtube-nocookie.com/embed/${videoId}${start ? `?start=${start}` : ''}" title="YouTube video player" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen loading="lazy"></iframe></span>`;

  const fallback = (type: string, url: string) =>
    `<span class="embed-block embed-fallback" data-embed-type="${escape(type)}" data-url="${escape(url)}"><a href="${escape(url)}" target="_blank" rel="${EXTERNAL_REL}">${escape(url)}</a></span>`;

  return (type: string, arg: string, env: unknown, map: [number, number] | null): string => {
    const value = arg.trim();
    if (type === 'card') {
      if (isHttpUrl(value)) return card(value);
      pushWarning(
        env,
        { code: 'embed-invalid', message: `@[card] の URL が不正です: ${value}` },
        map,
      );
      return escape(value);
    }
    if (type === 'youtube') {
      const yt = parseYoutube(value);
      if (yt) return youtube(yt.videoId, yt.start);
      pushWarning(
        env,
        { code: 'embed-invalid', message: `@[youtube] の動画 ID か URL が不正です: ${value}` },
        map,
      );
      return escape(value);
    }
    pushWarning(
      env,
      { code: 'embed-unsupported', message: `@[${type}] の埋め込みには対応していません` },
      map,
    );
    return isHttpUrl(value) ? fallback(type, value) : escape(value);
  };
}

function embedBlockRule(
  state: StateBlock,
  startLine: number,
  _endLine: number,
  silent: boolean,
): boolean {
  const start = state.bMarks[startLine]! + state.tShift[startLine]!;
  const max = state.eMarks[startLine]!;
  if (
    state.src.charCodeAt(start) !== 0x40 /* @ */ ||
    state.src.charCodeAt(start + 1) !== 0x5b /* [ */
  )
    return false;
  const m = EMBED_LINE_RE.exec(state.src.slice(start, max));
  if (!m || !ZENN_EMBEDS.has(m[1]!)) return false;
  if (silent) return true;
  const token = state.push('embed', 'span', 0);
  token.block = true;
  token.info = m[1]!;
  token.content = m[2]!;
  token.map = [startLine, startLine + 1];
  state.line = startLine + 1;
  return true;
}

const ALLOWED_PARENTS = new Set(['paragraph_open', 'container_details_open']);
const isBreak = (t: Token | undefined) => t?.type === 'softbreak' || t?.type === 'hardbreak';

/** Bare http(s) URLs alone on a line of a top-level paragraph become link cards (or YouTube players). */
function linkifyToCard(render: ReturnType<typeof createEmbedRenderer>) {
  return (state: StateCore): boolean => {
    const stack: string[] = [];
    for (const token of state.tokens) {
      if (token.nesting === 1) stack.push(token.type);
      else if (token.nesting === -1) stack.pop();
      if (token.type !== 'inline' || !token.children) continue;
      if (stack.at(-1) !== 'paragraph_open' || !stack.every((t) => ALLOWED_PARENTS.has(t)))
        continue;

      const children = token.children;
      if (!children.some((c) => c.type === 'link_open' && c.markup === 'linkify')) continue;
      const out: Token[] = [];
      for (let i = 0; i < children.length; i++) {
        const child = children[i]!;
        const rawHref = child.attrGet('href');
        const href = rawHref === null ? null : String(rawHref);
        const isLinkify = child.type === 'link_open' && child.markup === 'linkify';
        const closeIdx = i + 2;
        const startOfLine = i === 0 || isBreak(children[i - 1]);
        const endOfLine = closeIdx === children.length - 1 || isBreak(children[closeIdx + 1]);
        if (
          !isLinkify ||
          !href ||
          !isHttpUrl(href) ||
          children[closeIdx]?.type !== 'link_close' ||
          !startOfLine ||
          !endOfLine
        ) {
          out.push(child);
          continue;
        }
        if (isBreak(out.at(-1))) out.pop();
        const embed = new state.Token('html_inline', '', 0);
        embed.content = render(isYoutubeUrl(href) ? 'youtube' : 'card', href, state.env, token.map);
        out.push(embed);
        i = closeIdx;
        if (isBreak(children[i + 1])) i++;
      }
      token.children = out;
    }
    return true;
  };
}

export function embedPlugin(md: MarkdownIt): void {
  const render = createEmbedRenderer(md);
  md.block.ruler.before('fence', 'embed', embedBlockRule, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  });
  md.renderer.rules.embed = (tokens, idx, _options, env) => {
    const token = tokens[idx]!;
    return `<p>${render(token.info, token.content, env, token.map)}</p>\n`;
  };
  md.core.ruler.after('linkify', 'linkify_to_card', linkifyToCard(render));
}
