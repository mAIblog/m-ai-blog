const toHex = (buffer: ArrayBuffer | Uint8Array): string =>
  Array.from(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return toHex(digest);
}

export function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

/** Stable hash of the user-visible content of a revision. */
export function contentHash(input: {
  title: string;
  bodyMd: string;
  frontmatter?: unknown;
}): Promise<string> {
  return sha256Hex(JSON.stringify([input.title, input.bodyMd, input.frontmatter ?? null]));
}

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,98}[a-z0-9]$|^[a-z0-9]$/;
export const HANDLE_PATTERN = /^[A-Za-z0-9_]{1,30}$/;

const RESERVED_HANDLES = new Set([
  'admin',
  'api',
  'feed',
  'inbox',
  'login',
  'logout',
  'mcp',
  'media',
  'oauth',
  'settings',
  'signup',
  'users',
]);

/**
 * Slugs that collide with paths under /@handle/ (public pages, feeds, ActivityPub). Only new
 * and renamed slugs are checked; existing posts keep theirs.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'about',
  'api',
  'atom',
  'atom.xml',
  'contact',
  'diff',
  'drafts',
  'edit',
  'feed',
  'feed.xml',
  'followers',
  'following',
  'inbox',
  'index',
  'media',
  'members',
  'new',
  'outbox',
  'posts',
  'preview',
  'remote',
  'revisions',
  'rss',
  'rss.xml',
  'settings',
  'tags',
  'topics',
]);

export const isValidSlug = (slug: string): boolean => SLUG_PATTERN.test(slug);

export const isReservedSlug = (slug: string): boolean => RESERVED_SLUGS.has(slug.toLowerCase());

export const isValidHandle = (handle: string): boolean =>
  HANDLE_PATTERN.test(handle) && !RESERVED_HANDLES.has(handle.toLowerCase());

/** Zenn-style random slug (14 hex chars). */
export const generateSlug = (): string => randomHex(7);
