import { isZennImageUrl } from './fetcher.ts';

// Image references of Zenn Markdown ("![alt](url)", "![alt](url =250x)"), outside code.

export type ImageRefKind = 'local' | 'zenn' | 'external';

export interface ImageRef {
  /** The URL as written. */
  url: string;
  kind: ImageRefKind;
  /** For local images: the path inside the repository (e.g. "images/foo.png"). */
  path?: string;
}

const IMAGE_RE =
  /!\[((?:\\.|[^\]\\])*)\]\(\s*(<[^>\n]*>|[^\s)]+)((?:\s+=\d*x\d*)?(?:\s+"[^"\n]*")?)\s*\)/g;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

/** Calls `fn` on every stretch of Markdown that is not code (fenced blocks, inline code). */
function mapOutsideCode(markdown: string, fn: (text: string) => string): string {
  const lines = markdown.split('\n');
  let fence: string | null = null;
  const out: string[] = [];
  for (const line of lines) {
    const m = FENCE_RE.exec(line);
    if (fence) {
      if (m && m[1]![0] === fence[0] && m[1]!.length >= fence.length && line.trim() === m[1]) {
        fence = null;
      }
      out.push(line);
      continue;
    }
    if (m) {
      fence = m[1]!;
      out.push(line);
      continue;
    }
    // Inline code spans: split on backtick runs and leave the code parts alone.
    const parts = line.split(/(`+[^`]*?`+)/);
    out.push(parts.map((part, i) => (i % 2 === 1 ? part : fn(part))).join(''));
  }
  return out.join('\n');
}

const unwrap = (url: string) => (url.startsWith('<') && url.endsWith('>') ? url.slice(1, -1) : url);

/** Repository path of a local image reference, relative to the article in articles/. */
export function localImagePath(url: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//') || url.startsWith('#')) return null;
  const clean = url.split(/[?#]/)[0]!;
  let decoded: string;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    return null;
  }
  const base = decoded.startsWith('/') ? [] : ['articles'];
  const stack = [...base];
  for (const part of decoded.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  const path = stack.join('/');
  return path.startsWith('images/') ? path : null;
}

export function classifyImage(url: string): ImageRef {
  if (isZennImageUrl(url)) return { url, kind: 'zenn' };
  const path = localImagePath(url);
  if (path) return { url, kind: 'local', path };
  return { url, kind: 'external' };
}

/** Distinct image references of the Markdown, in order of appearance. */
export function findImages(markdown: string): ImageRef[] {
  const seen = new Map<string, ImageRef>();
  mapOutsideCode(markdown, (text) => {
    for (const m of text.matchAll(IMAGE_RE)) {
      const url = unwrap(m[2]!);
      if (!seen.has(url)) seen.set(url, classifyImage(url));
    }
    return text;
  });
  return [...seen.values()];
}

/** Replaces image URLs (as written) with new ones; everything else stays byte for byte. */
export function rewriteImages(markdown: string, replacements: ReadonlyMap<string, string>): string {
  if (replacements.size === 0) return markdown;
  return mapOutsideCode(markdown, (text) =>
    text.replaceAll(IMAGE_RE, (whole, alt: string, rawUrl: string, rest: string) => {
      const next = replacements.get(unwrap(rawUrl));
      return next === undefined ? whole : `![${alt}](${next}${rest})`;
    }),
  );
}

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
};

export const mimeFromPath = (path: string): string | null =>
  MIME_BY_EXTENSION[path.split('.').at(-1)?.toLowerCase() ?? ''] ?? null;

/** The image type from its first bytes (CDN URLs have no extension). */
export function sniffImageMime(bytes: Uint8Array): string | null {
  const at = (i: number) => bytes[i] ?? -1;
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image/png';
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg';
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46) return 'image/gif';
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(8, 12))) return 'image/avif';
  return null;
}
