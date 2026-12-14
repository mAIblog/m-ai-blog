import { describe, expect, it } from 'vite-plus/test';
import { hasSessionCookie } from './session-cookie.ts';

describe('hasSessionCookie', () => {
  it('detects the Better Auth session cookie', () => {
    expect(hasSessionCookie('a=1; better-auth.session_token=abc.def')).toBe(true);
    expect(hasSessionCookie('__Secure-better-auth.session_token=abc')).toBe(true);
    expect(hasSessionCookie('better-auth.session_token=')).toBe(false);
    expect(hasSessionCookie('xbetter-auth.session_token=abc')).toBe(false);
    expect(hasSessionCookie(null)).toBe(false);
  });
});
