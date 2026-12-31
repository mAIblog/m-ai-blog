import { describe, expect, it } from 'vite-plus/test';
import { safeNextPath, signupLabels, signupView } from './auth-form';

describe('safeNextPath', () => {
  it('keeps same-origin paths', () => {
    expect(safeNextPath('/dashboard/posts/1?x=1')).toBe('/dashboard/posts/1?x=1');
  });
  it('rejects external and protocol-relative targets', () => {
    for (const bad of [
      null,
      '',
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      'javascript:alert(1)',
    ]) {
      expect(safeNextPath(bad)).toBe('/');
    }
  });
});

describe('signupLabels', () => {
  it('asks for consent only when both the terms and the privacy policy are published', () => {
    expect(signupLabels({ terms: true, privacy: true }).submit).toBe(
      '利用規約とプライバシーポリシーに同意して登録',
    );
    expect(signupLabels({ terms: true, privacy: true }).github).toContain('同意して GitHub で登録');
    for (const legal of [
      undefined,
      { terms: false, privacy: false },
      { terms: true, privacy: false },
      { terms: false, privacy: true },
    ]) {
      expect(signupLabels(legal)).toEqual({ submit: '登録する', github: 'GitHub で登録' });
    }
  });
});

describe('signupView', () => {
  const base = { bootstrap: 'done' as const, inviteToken: null, invite: null };

  it('shows the form on open and approval sites', () => {
    expect(signupView({ ...base, registrationMode: 'open' })).toBe('form');
    expect(signupView({ ...base, registrationMode: 'approval' })).toBe('form');
  });

  it('hides the form on an invite-only site without a valid invite', () => {
    expect(signupView({ ...base, registrationMode: 'invite' })).toBe('invite-only');
    expect(
      signupView({
        ...base,
        registrationMode: 'invite',
        inviteToken: 'expired',
        invite: { valid: false },
      }),
    ).toBe('invite-only');
  });

  it('shows the form for a valid invite link', () => {
    expect(
      signupView({
        ...base,
        registrationMode: 'invite',
        inviteToken: 't',
        invite: { valid: true },
      }),
    ).toBe('form');
  });

  it('waits for the registration mode and the invite check instead of flashing the form', () => {
    expect(signupView({ ...base, registrationMode: null })).toBe('checking');
    expect(signupView({ ...base, registrationMode: 'invite', inviteToken: 't' })).toBe('checking');
  });

  it('keeps the form while the first admin is set up, or when the mode could not be read', () => {
    expect(signupView({ ...base, registrationMode: 'invite', bootstrap: 'token' })).toBe('form');
    expect(signupView({ ...base, registrationMode: 'unknown' })).toBe('form');
  });
});
