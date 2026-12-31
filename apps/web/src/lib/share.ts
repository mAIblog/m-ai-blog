// Share links for public pages. Plain links to each service's compose screen: no third-party
// script is loaded, and nothing reaches a service until the reader clicks.

export type ShareService = 'x' | 'bluesky' | 'hatena';

/** One line for compose screens that take a single text field: the title, then the URL. */
const textWithUrl = (title: string, url: string) => (title ? `${title}\n${url}` : url);

/** The compose (or bookmark) screen of service, prefilled with the page. */
export function shareUrl(service: ShareService, page: { url: string; title: string }): string {
  const { url, title } = page;
  switch (service) {
    case 'x': {
      const params = new URLSearchParams({ url });
      if (title) params.set('text', title);
      return `https://x.com/intent/post?${params}`;
    }
    case 'bluesky':
      return `https://bsky.app/intent/compose?${new URLSearchParams({ text: textWithUrl(title, url) })}`;
    case 'hatena': {
      const params = new URLSearchParams({ mode: 'confirm', url });
      if (title) params.set('title', title);
      return `https://b.hatena.ne.jp/add?${params}`;
    }
  }
}

// A host name (labels of letters, digits and hyphens, at least one dot), with an optional port.
const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const isHost = (value: string) => {
  const [name = '', port, ...rest] = value.split(':');
  if (rest.length > 0 || name.length > 253 || !HOST_NAME.test(name)) return false;
  return port === undefined || /^\d{1,5}$/.test(port);
};

/**
 * The server a reader typed for Misskey / Mastodon, as a bare host ("misskey.io"), or null when
 * it is not one. Accepts "misskey.io", "https://misskey.io/", "@me@misskey.io" and "me@misskey.io".
 */
export function normalizeInstance(input: string): string | null {
  let value = input.trim().toLowerCase();
  if (!value) return null;
  value = value.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  // A full handle (@user@host or user@host): the server is the part after the last @.
  const at = value.lastIndexOf('@');
  if (at >= 0) value = value.slice(at + 1);
  return isHost(value) ? value : null;
}

/**
 * The share screen on a Misskey or Mastodon server. Both read the post body from `text` on
 * /share, so the title and URL go there together.
 */
export function fediverseShareUrl(host: string, page: { url: string; title: string }): string {
  return `https://${host}/share?${new URLSearchParams({ text: textWithUrl(page.title, page.url) })}`;
}

// Signed-in pages and forms: nothing to share. Post pages place their own buttons in the article.
const PRIVATE_EXACT = new Set([
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/account',
  '/me',
  '/contact',
]);
const PRIVATE_PREFIX = ['/dashboard', '/admin', '/preview', '/api'];
const BLOG_CONTACT = /^\/@[^/]+\/contact$/;
const POST_PATH = /^\/@[^/]+\/[^/]+$/;

/**
 * Where a page shows its share buttons: 'page' when the page renders them itself (articles),
 * 'layout' for the other public pages (above the site footer), 'none' for private pages and forms.
 */
export function sharePlacement(pathname: string): 'page' | 'layout' | 'none' {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (PRIVATE_EXACT.has(path) || BLOG_CONTACT.test(path)) return 'none';
  if (PRIVATE_PREFIX.some((p) => path === p || path.startsWith(`${p}/`))) return 'none';
  if (path.endsWith('.xml')) return 'none';
  return POST_PATH.test(path) ? 'page' : 'layout';
}

// Query parameters that only track where a visitor came from (or preview a theme): left out of
// the shared link.
const DROPPED_PARAMS = /^(utm_.+|fbclid|gclid|theme-preview)$/;

/** The address to share for a request: origin, path and the query minus tracking parameters. */
export function shareableUrl(url: URL): string {
  const out = new URL(url.pathname, url.origin);
  for (const [key, value] of url.searchParams) {
    if (!DROPPED_PARAMS.test(key)) out.searchParams.append(key, value);
  }
  return out.toString();
}
