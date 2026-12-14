import type { RegistrationMode } from '@m-ai-blog/core';

export type RegistrationDecision =
  | { allow: true; role: 'admin' | 'member' }
  | { allow: false; reason: 'registration_closed' };

/**
 * Decides whether a new account may be created.
 * The very first account bootstraps the instance and becomes its admin, whatever the mode.
 * 'invite' and 'approval' do not accept self sign-up (invitations are created by an admin).
 */
export function decideRegistration(input: {
  mode: RegistrationMode;
  existingUsers: number;
}): RegistrationDecision {
  if (input.existingUsers === 0) return { allow: true, role: 'admin' };
  if (input.mode === 'open') return { allow: true, role: 'member' };
  return { allow: false, reason: 'registration_closed' };
}
