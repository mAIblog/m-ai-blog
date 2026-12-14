import { describe, expect, it } from 'vite-plus/test';
import { decideRegistration } from './registration.ts';

describe('decideRegistration', () => {
  it('lets the first account in as admin even when registration is closed', () => {
    expect(decideRegistration({ mode: 'invite', existingUsers: 0 })).toEqual({
      allow: true,
      role: 'admin',
    });
  });
  it('accepts members only in open mode', () => {
    expect(decideRegistration({ mode: 'open', existingUsers: 3 })).toEqual({
      allow: true,
      role: 'member',
    });
    for (const mode of ['invite', 'approval'] as const) {
      expect(decideRegistration({ mode, existingUsers: 3 })).toEqual({
        allow: false,
        reason: 'registration_closed',
      });
    }
  });
});
