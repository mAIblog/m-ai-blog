import type { Context } from 'hono';
import type { Auth } from './auth.ts';
import type { AppEnv } from './types.ts';

/**
 * Re-authentication before the account is deleted (design §3.1), kept behind a port so the
 * API tests can stand in for Better Auth.
 */
export interface AccountAuth {
  /** Whether the password is the signed-in user's current one (false without a password). */
  verifyPassword(headers: Headers, password: string): Promise<boolean>;
  /** When the current web session began; a passkey (or any) sign-in just now counts as proof. */
  sessionCreatedAt(c: Context<AppEnv>): Date | null;
  /** Set-Cookie values that drop the session cookies once the account is gone. */
  expiredSessionCookies(): Promise<string[]>;
}

const expired = (
  name: string,
  options: { secure?: boolean; path?: string; domain?: string | undefined },
): string =>
  [
    `${name}=`,
    `Path=${options.path ?? '/'}`,
    ...(options.domain ? [`Domain=${options.domain}`] : []),
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax',
    ...(options.secure || name.startsWith('__Secure-') ? ['Secure'] : []),
  ].join('; ');

export function betterAuthAccountAuth(auth: Auth): AccountAuth {
  return {
    async verifyPassword(headers, password) {
      try {
        const result = await auth.api.verifyPassword({ body: { password }, headers });
        return result.status === true;
      } catch {
        // INVALID_PASSWORD, no password set, or no session
        return false;
      }
    },
    sessionCreatedAt(c) {
      const createdAt = c.get('session')?.createdAt;
      return createdAt ? new Date(createdAt) : null;
    },
    async expiredSessionCookies() {
      const { authCookies } = await auth.$context;
      return [
        authCookies.sessionToken,
        authCookies.sessionData,
        authCookies.dontRememberToken,
        authCookies.accountData,
      ].map((cookie) => expired(cookie.name, cookie.attributes));
    },
  };
}
