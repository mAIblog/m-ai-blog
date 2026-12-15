import type { InstanceRole, RegistrationMode } from '../domain.ts';
import type { InviteSource, UserStatus } from './repository.ts';

export type RegistrationDecision =
  | { allow: true; role: InstanceRole; status: UserStatus }
  | {
      allow: false;
      /** bootstrap_required: the instance has no admin yet and this sign-up lacks the bootstrap token. */
      reason: 'registration_closed' | 'invite_required' | 'invite_invalid' | 'bootstrap_required';
    };

/**
 * Decides whether a new account may be created and in what state.
 * - bootstrap: this sign-up atomically claimed the empty instance and becomes its admin.
 * - invite: an instance invite was consumed for this sign-up (already validated).
 * - inviteRejected: a token was presented but could not be used.
 * In approval mode, invites issued by org managers (source 'org') still need an admin's approval;
 * invites issued by instance admins do not.
 */
export function decideRegistration(input: {
  mode: RegistrationMode;
  bootstrap: boolean;
  invite?: { role: InstanceRole; source: InviteSource } | null;
  inviteRejected?: boolean;
}): RegistrationDecision {
  if (input.bootstrap) return { allow: true, role: 'admin', status: 'active' };
  if (input.invite) {
    const pending = input.mode === 'approval' && input.invite.source === 'org';
    return { allow: true, role: input.invite.role, status: pending ? 'pending' : 'active' };
  }
  if (input.mode === 'open') return { allow: true, role: 'member', status: 'active' };
  if (input.mode === 'approval') return { allow: true, role: 'member', status: 'pending' };
  return { allow: false, reason: input.inviteRejected ? 'invite_invalid' : 'invite_required' };
}
