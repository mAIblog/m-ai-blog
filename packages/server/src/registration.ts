import { BOOTSTRAP_COOKIE, INVITE_COOKIE } from '@m-ai-blog/core';

export { decideRegistration, type RegistrationDecision } from '@m-ai-blog/core';

const readCookie = (header: string | null, name: string): string | null => {
  for (const part of (header ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) {
      try {
        return decodeURIComponent(rest.join('='));
      } catch {
        return null;
      }
    }
  }
  return null;
};

type AuthRequest = { headers?: Headers | null; url?: string | null };

const readToken = (input: AuthRequest, cookie: string, query: string): string | null => {
  const fromCookie = readCookie(input.headers?.get('cookie') ?? null, cookie);
  if (fromCookie) return fromCookie;
  if (!input.url) return null;
  try {
    return new URL(input.url).searchParams.get(query);
  } catch {
    return null;
  }
};

/**
 * Invite token of a sign-up request: the HttpOnly cookie set by POST /api/invites/:token/claim
 * (survives OAuth redirects), or an `invite` query parameter on the auth request itself.
 */
export function readInviteToken(input: AuthRequest): string | null {
  return readToken(input, INVITE_COOKIE, 'invite');
}

/**
 * Bootstrap token of a sign-up request: the HttpOnly cookie set by POST /api/bootstrap/claim, or a
 * `bootstrap` query parameter on the auth request itself.
 */
export function readBootstrapToken(input: AuthRequest): string | null {
  return readToken(input, BOOTSTRAP_COOKIE, 'bootstrap');
}

export const MAX_DISPLAY_NAME_LENGTH = 50;

// Line breaks (incl. U+2028 / U+2029) and other control characters.
// oxlint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f\u{2028}\u{2029}]/u;
// oxlint-disable-next-line no-control-regex
const CONTROL_ALL = /[\x00-\x1f\x7f\u{2028}\u{2029}]+/gu;
// Schemes, www., and host-like "word.tld" with a common TLD (so "Mr.Smith" or "J.R.R." pass).
const URL_LIKE =
  /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.|[a-z0-9-]+\.(?:com|net|org|io|dev|app|jp|co|xyz|info|me|ly|gg|sh|ai|link|site|online|top|ru|cn|biz|us|uk|de|tk|ml|ga|cf|gq|cc|tv|to|page|blog|club|shop)\b)/i;

export type DisplayNameProblem = 'empty' | 'too_long' | 'line_break' | 'url';

/** Why a user-chosen display name is refused (sign-up / profile), or null when it is fine. */
export function displayNameProblem(name: unknown): DisplayNameProblem | null {
  if (typeof name !== 'string' || !name.trim()) return 'empty';
  if (Array.from(name.trim()).length > MAX_DISPLAY_NAME_LENGTH) return 'too_long';
  if (CONTROL.test(name)) return 'line_break';
  if (URL_LIKE.test(name)) return 'url';
  return null;
}

/**
 * Display names that come from an OAuth provider cannot be refused (the sign-up would just
 * fail), so they are cleaned instead: control characters and links removed, length capped.
 */
export function safeDisplayName(name: string | null | undefined, fallback = 'user'): string {
  const cleaned = (name ?? '')
    .replace(CONTROL_ALL, ' ')
    .split(/\s+/)
    .filter((word) => !URL_LIKE.test(word))
    .join(' ')
    .trim();
  const capped = Array.from(cleaned).slice(0, MAX_DISPLAY_NAME_LENGTH).join('').trim();
  return capped || fallback;
}
