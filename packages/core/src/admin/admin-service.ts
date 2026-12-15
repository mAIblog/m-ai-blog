import type { Id, InstanceRole, RegistrationMode } from '../domain.ts';
import { DomainError, forbidden, notFound } from '../errors.ts';
import { NotificationService } from '../notifications/notification-service.ts';
import type { Principal } from '../principal.ts';
import { audit } from '../services/audit.ts';
import type { ServiceContext } from '../services/context.ts';
import {
  requireInstanceAdmin,
  requireSessionPrincipal,
  requireVerifiedEmail,
} from '../services/permissions.ts';
import { bootstrapTokenMatches, type BootstrapState } from './bootstrap-token.ts';
import { hashInviteToken, isWellFormedInviteToken, newInviteToken } from './invite-token.ts';
import { decideRegistration, type RegistrationDecision } from './registration-policy.ts';
import type { InstanceInviteRecord, InviteSource, UserDetail, UserStatus } from './repository.ts';

export const INVITE_PATH_PREFIX = '/signup?invite=';
export const DEFAULT_INVITE_TTL_HOURS = 7 * 24;
export const MAX_INVITE_TTL_HOURS = 90 * 24;

export type InviteState = 'active' | 'expired' | 'revoked' | 'used_up';

const lastAdmin = () =>
  new DomainError('invalid_state', 'the instance needs at least one active admin', {
    reason: 'last_admin',
  });

export interface InviteView {
  id: Id;
  email: string | null;
  role: InstanceRole;
  maxUses: number | null;
  usedCount: number;
  expiresAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  source: InviteSource;
  note: string | null;
  createdByUserId: Id | null;
  createdAt: Date;
  state: InviteState;
}

export interface CreatedInvite {
  invite: InviteView;
  /** Shown once; only its hash is stored. */
  token: string;
  /** Relative sign-up URL carrying the token. */
  path: string;
}

export interface CreateInviteInput {
  email?: string | null;
  role?: InstanceRole;
  /** Default 1 (single use); null for unlimited until expiry. */
  maxUses?: number | null;
  expiresInHours?: number;
  note?: string | null;
}

export interface InviteInspection {
  valid: boolean;
  reason?: Exclude<InviteState, 'active'> | 'not_found';
  email: string | null;
  role: InstanceRole | null;
  expiresAt: Date | null;
}

export type AdmissionResult = RegistrationDecision & { inviteId?: Id };

export const inviteState = (invite: InstanceInviteRecord, now: Date): InviteState => {
  if (invite.revokedAt) return 'revoked';
  if (invite.expiresAt.getTime() <= now.getTime()) return 'expired';
  if (invite.maxUses !== null && invite.usedCount >= invite.maxUses) return 'used_up';
  return 'active';
};

const toView = (invite: InstanceInviteRecord, now: Date): InviteView => {
  const { tokenHash: _hash, ...rest } = invite;
  return { ...rest, state: inviteState(invite, now) };
};

const normalizeEmail = (email: string | null | undefined): string | null => {
  const value = email?.trim().toLowerCase();
  return value ? value : null;
};

/** Sign-up admission (Better Auth hooks) and invite inspection. No principal: runs pre-account. */
export class RegistrationService {
  readonly #ctx: ServiceContext;
  readonly #notifications: NotificationService;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
    this.#notifications = new NotificationService(ctx);
  }

  async getMode(): Promise<RegistrationMode> {
    return (await this.#ctx.repo.getInstanceSettings()).registrationMode;
  }

  /** How the first admin can be created (see BootstrapState); 'done' once the instance has one. */
  async getBootstrapState(): Promise<BootstrapState> {
    if (await this.#ctx.repo.isBootstrapped()) return 'done';
    const { bootstrapToken, requireBootstrapToken } = this.#ctx.config;
    if (bootstrapToken) return 'token';
    return requireBootstrapToken ? 'locked' : 'open';
  }

  /** Whether a presented bootstrap token is the configured one (constant-time). */
  async checkBootstrapToken(token: string | null | undefined): Promise<boolean> {
    return bootstrapTokenMatches(token, this.#ctx.config.bootstrapToken);
  }

  async inspectInvite(token: string): Promise<InviteInspection> {
    const invite = await this.#findByToken(token);
    if (!invite)
      return { valid: false, reason: 'not_found', email: null, role: null, expiresAt: null };
    const state = inviteState(invite, this.#ctx.clock.now());
    return {
      valid: state === 'active',
      ...(state !== 'active' && { reason: state }),
      email: invite.email,
      role: invite.role,
      expiresAt: invite.expiresAt,
    };
  }

  /**
   * Decides a sign-up. Side effects are atomic single statements: claiming the bootstrap flag
   * (first account becomes admin; only with the bootstrap token when one is configured or
   * required) and consuming one use of the presented invite.
   */
  async admit(input: {
    email: string;
    inviteToken?: string | null;
    bootstrapToken?: string | null;
  }): Promise<AdmissionResult> {
    const { repo, clock, config } = this.#ctx;
    const settings = await repo.getInstanceSettings();
    // With a bootstrap token configured (or required), only its holder may claim the empty
    // instance, and nobody else gets in, whatever the mode, until that has happened.
    const guarded = config.bootstrapToken !== null || config.requireBootstrapToken;
    if (!guarded || (await this.checkBootstrapToken(input.bootstrapToken))) {
      if (await repo.claimBootstrap()) {
        return decideRegistration({ mode: settings.registrationMode, bootstrap: true });
      }
    } else if (!(await repo.isBootstrapped())) {
      return { allow: false, reason: 'bootstrap_required' };
    }
    let consumed: InstanceInviteRecord | null = null;
    let inviteRejected = false;
    if (input.inviteToken) {
      const invite = await this.#findByToken(input.inviteToken);
      consumed = invite
        ? await repo.consumeInstanceInvite(invite.id, { at: clock.now(), email: input.email })
        : null;
      inviteRejected = !consumed;
    }
    const decision = decideRegistration({
      mode: settings.registrationMode,
      bootstrap: false,
      invite: consumed ? { role: consumed.role, source: consumed.source } : null,
      inviteRejected,
    });
    return consumed && decision.allow ? { ...decision, inviteId: consumed.id } : decision;
  }

  /**
   * After the account exists: bind org invitations that came with the consumed invite token and
   * tell admins about pending users.
   */
  async onUserCreated(user: {
    id: Id;
    email: string;
    name: string;
    status: UserStatus;
    inviteId?: Id | null;
  }): Promise<void> {
    const { repo } = this.#ctx;
    const invitations = user.inviteId
      ? await repo.attachOrgInvitationsByInstanceInvite(user.inviteId, user.id)
      : [];
    for (const invitation of invitations) {
      const org = await repo.getActor(invitation.orgActorId);
      await this.#notifications.notify({
        userIds: [user.id],
        kind: 'org_invitation',
        actorUserId: invitation.invitedByUserId,
        subjectType: 'org_invitation',
        subjectId: invitation.id,
        data: {
          orgHandle: org?.handle ?? null,
          orgName: org?.displayName ?? null,
          role: invitation.role,
        },
      });
    }
    if (user.status === 'pending') {
      await this.#notifications.notifyInstanceAdmins({
        kind: 'user_pending_approval',
        subjectType: 'user',
        subjectId: user.id,
        data: { name: user.name, email: user.email },
      });
    }
  }

  async #findByToken(token: string): Promise<InstanceInviteRecord | null> {
    if (!isWellFormedInviteToken(token)) return null;
    return this.#ctx.repo.findInstanceInviteByTokenHash(await hashInviteToken(token));
  }
}

/** Instance administration: users, approvals, invites and the registration mode. */
export class AdminService {
  readonly #ctx: ServiceContext;
  readonly #notifications: NotificationService;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
    this.#notifications = new NotificationService(ctx);
  }

  async #requireAdmin(principal: Principal, action: string): Promise<void> {
    requireSessionPrincipal(principal, action);
    await requireInstanceAdmin(this.#ctx.repo, principal);
  }

  async listUsers(
    principal: Principal,
    query: { status?: UserStatus; limit?: number; offset?: number } = {},
  ): Promise<{ users: UserDetail[]; total: number; pendingCount: number }> {
    await this.#requireAdmin(principal, 'listing users');
    const { repo } = this.#ctx;
    const [users, total, pendingCount] = await Promise.all([
      repo.listUsers({
        ...(query.status && { status: query.status }),
        limit: Math.min(Math.max(query.limit ?? 50, 1), 200),
        offset: Math.max(query.offset ?? 0, 0),
      }),
      repo.countUsers(query.status),
      repo.countUsers('pending'),
    ]);
    return { users, total, pendingCount };
  }

  /** Role change, suspension and reinstatement. Pending users go through approve/reject. */
  async updateUser(
    principal: Principal,
    userId: Id,
    patch: { role?: InstanceRole; status?: 'active' | 'suspended' },
  ): Promise<UserDetail> {
    await this.#requireAdmin(principal, 'changing users');
    const { repo } = this.#ctx;
    const user = await repo.getUserDetail(userId);
    if (!user) throw notFound('user');
    if (user.status === 'pending') {
      throw new DomainError('invalid_state', 'approve or reject pending users first', {
        reason: 'user_pending',
      });
    }
    const demotes = patch.role === 'member' && user.role === 'admin';
    const suspends = patch.status === 'suspended' && user.status !== 'suspended';
    if (userId === principal.userId && (demotes || suspends)) {
      throw new DomainError('forbidden', 'you cannot demote or suspend yourself', {
        reason: 'self_change',
      });
    }
    if (
      (demotes || suspends) &&
      user.role === 'admin' &&
      user.status === 'active' &&
      (await repo.countActiveAdmins()) <= 1
    ) {
      throw lastAdmin();
    }
    // The check above gives the usual answer; this UPDATE recounts the other active admins
    // itself, so two admins demoting or suspending each other at once cannot both succeed.
    const updated = await repo.updateUserKeepingAdmin(userId, {
      ...(patch.role && { role: patch.role }),
      ...(patch.status && { status: patch.status }),
    });
    if (!updated) {
      if (await repo.getUserDetail(userId)) throw lastAdmin();
      throw notFound('user');
    }
    if (suspends) await repo.deleteSessionsOfUser(userId);
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'admin.update_user',
      targetType: 'user',
      targetId: userId,
      metadata: { ...patch },
    });
    return updated;
  }

  async approveUser(principal: Principal, userId: Id): Promise<UserDetail> {
    await this.#requireAdmin(principal, 'approving users');
    const { repo } = this.#ctx;
    const user = await this.#requirePending(userId);
    const updated = await repo.updateUser(user.id, { status: 'active' });
    if (!updated) throw notFound('user');
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'admin.approve_user',
      targetType: 'user',
      targetId: userId,
    });
    await this.#notifications.notify({
      userIds: [userId],
      kind: 'registration_approved',
      actorUserId: principal.userId,
    });
    return updated;
  }

  /** Rejecting deletes the pending account (the address can sign up again later). */
  async rejectUser(principal: Principal, userId: Id): Promise<{ deleted: Id }> {
    await this.#requireAdmin(principal, 'rejecting users');
    const user = await this.#requirePending(userId);
    await this.#ctx.repo.deleteUser(user.id);
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'admin.reject_user',
      targetType: 'user',
      targetId: userId,
      metadata: { email: user.email },
    });
    return { deleted: userId };
  }

  async getRegistrationMode(principal: Principal): Promise<{ mode: RegistrationMode }> {
    await this.#requireAdmin(principal, 'reading registration settings');
    return { mode: (await this.#ctx.repo.getInstanceSettings()).registrationMode };
  }

  async setRegistrationMode(
    principal: Principal,
    mode: RegistrationMode,
  ): Promise<{ mode: RegistrationMode }> {
    await this.#requireAdmin(principal, 'changing registration settings');
    const updated = await this.#ctx.repo.updateInstanceSettings({ registrationMode: mode });
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'admin.registration_mode',
      metadata: { mode },
    });
    return { mode: updated.registrationMode };
  }

  async createInvite(principal: Principal, input: CreateInviteInput): Promise<CreatedInvite> {
    await this.#requireAdmin(principal, 'creating invites');
    const created = await issueInstanceInvite(this.#ctx, principal.userId, {
      ...input,
      source: 'admin',
    });
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'admin.create_invite',
      targetType: 'instance_invite',
      targetId: created.invite.id,
      metadata: { email: created.invite.email, role: created.invite.role },
    });
    return created;
  }

  async listInvites(principal: Principal): Promise<InviteView[]> {
    await this.#requireAdmin(principal, 'listing invites');
    const now = this.#ctx.clock.now();
    return (await this.#ctx.repo.listInstanceInvites()).map((i) => toView(i, now));
  }

  async revokeInvite(principal: Principal, inviteId: Id): Promise<InviteView> {
    await this.#requireAdmin(principal, 'revoking invites');
    const { repo, clock } = this.#ctx;
    const existing = await repo.getInstanceInvite(inviteId);
    if (!existing) throw notFound('invite');
    const revoked = await repo.revokeInstanceInvite(inviteId, clock.now());
    if (!revoked) throw new DomainError('invalid_state', 'invite is already revoked');
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'admin.revoke_invite',
      targetType: 'instance_invite',
      targetId: inviteId,
    });
    return toView(revoked, clock.now());
  }

  async #requirePending(userId: Id): Promise<UserDetail> {
    const user = await this.#ctx.repo.getUserDetail(userId);
    if (!user) throw notFound('user');
    if (user.status !== 'pending') {
      throw new DomainError('invalid_state', 'user is not awaiting approval', {
        reason: 'not_pending',
      });
    }
    return user;
  }
}

/** Creates an instance invite (admin UI, or an org manager inviting an unregistered email). */
export async function issueInstanceInvite(
  ctx: ServiceContext,
  createdByUserId: Id,
  input: CreateInviteInput & { source: InviteSource },
): Promise<CreatedInvite> {
  await requireVerifiedEmail(ctx, createdByUserId, 'issuing invites');
  const hours = input.expiresInHours ?? DEFAULT_INVITE_TTL_HOURS;
  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_INVITE_TTL_HOURS) {
    throw new DomainError('validation', `expiresInHours must be within 1..${MAX_INVITE_TTL_HOURS}`);
  }
  const maxUses = input.maxUses === undefined ? 1 : input.maxUses;
  if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
    throw new DomainError('validation', 'maxUses must be a positive integer or null');
  }
  const role = input.role ?? 'member';
  if (input.source === 'org' && role !== 'member') throw forbidden('org invites are member only');
  const token = newInviteToken();
  const invite = await ctx.repo.insertInstanceInvite({
    tokenHash: await hashInviteToken(token),
    email: normalizeEmail(input.email),
    role,
    maxUses,
    expiresAt: new Date(ctx.clock.now().getTime() + hours * 60 * 60 * 1000),
    source: input.source,
    note: input.note?.trim() || null,
    createdByUserId,
  });
  return {
    invite: toView(invite, ctx.clock.now()),
    token,
    path: `${INVITE_PATH_PREFIX}${token}`,
  };
}
