import { describe, expect, it } from 'vite-plus/test';
import { decideRegistration, readBootstrapToken, readInviteToken } from './registration.ts';
import { isPublicDeployment, requiresBootstrapToken } from './services.ts';

describe('decideRegistration', () => {
  it('lets the bootstrap account in as admin whatever the mode', () => {
    expect(decideRegistration({ mode: 'invite', bootstrap: true })).toEqual({
      allow: true,
      role: 'admin',
      status: 'active',
    });
  });

  it('applies the registration mode without an invite', () => {
    expect(decideRegistration({ mode: 'open', bootstrap: false })).toEqual({
      allow: true,
      role: 'member',
      status: 'active',
    });
    expect(decideRegistration({ mode: 'approval', bootstrap: false })).toEqual({
      allow: true,
      role: 'member',
      status: 'pending',
    });
    expect(decideRegistration({ mode: 'invite', bootstrap: false })).toEqual({
      allow: false,
      reason: 'invite_required',
    });
    expect(decideRegistration({ mode: 'invite', bootstrap: false, inviteRejected: true })).toEqual({
      allow: false,
      reason: 'invite_invalid',
    });
  });

  it('honours invites; org-issued invites still need approval in approval mode', () => {
    const admin = { role: 'admin' as const, source: 'admin' as const };
    const org = { role: 'member' as const, source: 'org' as const };
    expect(decideRegistration({ mode: 'invite', bootstrap: false, invite: admin })).toEqual({
      allow: true,
      role: 'admin',
      status: 'active',
    });
    expect(decideRegistration({ mode: 'approval', bootstrap: false, invite: admin })).toMatchObject(
      { status: 'active' },
    );
    expect(decideRegistration({ mode: 'approval', bootstrap: false, invite: org })).toMatchObject({
      status: 'pending',
    });
    expect(decideRegistration({ mode: 'invite', bootstrap: false, invite: org })).toMatchObject({
      status: 'active',
    });
  });
});

describe('readInviteToken', () => {
  it('prefers the cookie and falls back to the query', () => {
    const headers = new Headers({ cookie: 'a=1; mab_invite=abc; b=2' });
    expect(readInviteToken({ headers, url: 'http://x/api/auth/sign-up/email?invite=q' })).toBe(
      'abc',
    );
    expect(readInviteToken({ url: 'http://x/api/auth/sign-up/email?invite=q' })).toBe('q');
    expect(readInviteToken({})).toBeNull();
  });
});

describe('readBootstrapToken', () => {
  it('prefers the cookie and falls back to the query', () => {
    const headers = new Headers({ cookie: 'mab_invite=i; mab_bootstrap=tok' });
    expect(
      readBootstrapToken({ headers, url: 'http://x/api/auth/sign-up/email?bootstrap=q' }),
    ).toBe('tok');
    expect(readBootstrapToken({ url: 'http://x/api/auth/sign-up/email?bootstrap=q' })).toBe('q');
    expect(readBootstrapToken({ url: 'http://x/api/auth/sign-up/email?invite=q' })).toBeNull();
  });
});

describe('isPublicDeployment', () => {
  it('treats loopback origins as local development', () => {
    for (const url of [
      'http://localhost:3000',
      'http://127.0.0.1:8787',
      'http://[::1]:3000',
      'http://blog.localhost:3000',
    ]) {
      expect(isPublicDeployment(url)).toBe(false);
    }
  });

  it('treats any other origin as a deployment that needs BOOTSTRAP_TOKEN', () => {
    expect(isPublicDeployment('https://blog.maiblog.dev')).toBe(true);
    expect(isPublicDeployment('https://m-ai-blog.example.workers.dev')).toBe(true);
  });

  it('fails closed on a missing, unreadable or wildcard URL', () => {
    for (const url of [undefined, '', 'not a url', 'http://0.0.0.0:3000']) {
      expect(isPublicDeployment(url)).toBe(true);
    }
  });
});

describe('requiresBootstrapToken', () => {
  it('needs the token unless a loopback origin explicitly opts out', () => {
    expect(requiresBootstrapToken({ BETTER_AUTH_URL: 'http://localhost:3000' })).toBe(true);
    expect(
      requiresBootstrapToken({
        BETTER_AUTH_URL: 'http://localhost:3000',
        ALLOW_INSECURE_LOCAL_BOOTSTRAP: 'true',
      }),
    ).toBe(false);
  });

  it('ignores the opt-out on a public or missing URL', () => {
    for (const BETTER_AUTH_URL of ['https://blog.maiblog.dev', undefined]) {
      expect(
        requiresBootstrapToken({ BETTER_AUTH_URL, ALLOW_INSECURE_LOCAL_BOOTSTRAP: 'true' }),
      ).toBe(true);
    }
  });
});
