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
