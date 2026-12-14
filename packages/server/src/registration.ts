import { INVITE_COOKIE } from '@m-ai-blog/core';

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

/**
 * Invite token of a sign-up request: the HttpOnly cookie set by POST /api/invites/:token/claim
 * (survives OAuth redirects), or an `invite` query parameter on the auth request itself.
 */
export function readInviteToken(input: {
  headers?: Headers | null;
  url?: string | null;
}): string | null {
  const fromCookie = readCookie(input.headers?.get('cookie') ?? null, INVITE_COOKIE);
  if (fromCookie) return fromCookie;
  if (!input.url) return null;
  try {
    return new URL(input.url).searchParams.get('invite');
  } catch {
    return null;
  }
}
