// Better Auth's session cookie, with the __Secure- prefix it uses on https.
const SESSION_COOKIE = /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=[^;]+/;

export const hasSessionCookie = (cookieHeader: string | null): boolean =>
  cookieHeader !== null && SESSION_COOKIE.test(cookieHeader);
