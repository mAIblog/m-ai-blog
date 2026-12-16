// Cloudflare Web Analytics (optional). With the var CF_WEB_ANALYTICS_TOKEN set, the root layout
// adds the beacon to the pages readers see; without it nothing is rendered. docs/operations.md
// explains how to get the token. The script has no integrity attribute: Cloudflare does not
// version-pin the manually embedded beacon, so a fixed hash would break when it is updated.

export const WEB_ANALYTICS_BEACON_SRC = 'https://static.cloudflareinsights.com/beacon.min.js';

/**
 * Areas that never load the beacon. The beacon reports the page URL to Cloudflare, and these pages
 * are not reader traffic:
 * - /preview/:token: the token in the URL opens an unpublished revision (the page also sends
 *   Referrer-Policy: no-referrer), so it must not leave the instance.
 * - /dashboard, /admin, /account, /me: signed-in work screens of authors and admins (the OAuth
 *   consent screen is under /dashboard). Counting them would mix the operators' own use into the
 *   readers' numbers.
 * - /login, /signup, /forgot-password, /reset-password: their URLs can carry one-time tokens
 *   (?bootstrap=, password reset links).
 * Links from public pages into these areas are plain <a> (full page loads), so the beacon's
 * single-page-app tracking does not follow a reader into them.
 */
const EXCLUDED_PREFIXES = [
  '/preview',
  '/dashboard',
  '/admin',
  '/account',
  '/me',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
];

const isExcluded = (pathname: string): boolean =>
  EXCLUDED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

/** The Web Analytics site token to embed on this page, or null for no beacon. */
export function webAnalyticsTokenFor(
  env: { CF_WEB_ANALYTICS_TOKEN?: string },
  pathname: string,
): string | null {
  const token = env.CF_WEB_ANALYTICS_TOKEN?.trim();
  if (!token || isExcluded(pathname)) return null;
  return token;
}

/** The data-cf-beacon attribute value for a site token. */
export const webAnalyticsBeaconConfig = (token: string): string => JSON.stringify({ token });
