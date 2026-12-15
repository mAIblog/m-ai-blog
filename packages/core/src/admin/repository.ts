import type { Id, InstanceRole, OrgRole } from '../domain.ts';

export type UserStatus = 'active' | 'pending' | 'suspended';

export interface UserDetail {
  id: Id;
  name: string;
  email: string;
  role: InstanceRole;
  status: UserStatus;
  inviteId: Id | null;
  /** Better Auth's emailVerified: the address was confirmed by a link (or a trusted OAuth IdP). */
  emailVerified: boolean;
  createdAt: Date;
}

export type InviteSource = 'admin' | 'org';

export interface InstanceInviteRecord {
  id: Id;
  tokenHash: string;
  email: string | null;
  role: InstanceRole;
  /** null: unlimited until expiry. */
  maxUses: number | null;
  usedCount: number;
  expiresAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  source: InviteSource;
  note: string | null;
  createdByUserId: Id | null;
  createdAt: Date;
}

export type NewInstanceInvite = Omit<
  InstanceInviteRecord,
  'id' | 'usedCount' | 'revokedAt' | 'lastUsedAt' | 'createdAt'
>;

export type OrgInvitationStatus = 'pending' | 'accepted' | 'declined' | 'revoked';

export interface OrgInvitationRecord {
  id: Id;
  orgActorId: Id;
  email: string | null;
  invitedUserId: Id | null;
  role: OrgRole;
  status: OrgInvitationStatus;
  invitedByUserId: Id | null;
  instanceInviteId: Id | null;
  expiresAt: Date;
  respondedAt: Date | null;
  createdAt: Date;
}

export type NewOrgInvitation = Omit<
  OrgInvitationRecord,
  'id' | 'status' | 'respondedAt' | 'createdAt'
>;

export interface OrgRecord {
  actorId: Id;
  createdByUserId: Id | null;
  showPostAuthor: boolean;
  avatarAssetId: Id | null;
}

export interface UserListQuery {
  status?: UserStatus;
  limit: number;
  offset: number;
}

/** Users, sign-up invitations and org membership management. */
export interface MembershipRepository {
  /** Atomically marks the instance as bootstrapped; true only for the one caller that did it. */
  claimBootstrap(): Promise<boolean>;
  /** Whether the instance already has its first admin (flag set, or any account exists). */
  isBootstrapped(): Promise<boolean>;

  getUserDetail(id: Id): Promise<UserDetail | null>;
  listUsers(query: UserListQuery): Promise<UserDetail[]>;
  countUsers(status?: UserStatus): Promise<number>;
  updateUser(
    id: Id,
    patch: Partial<Pick<UserDetail, 'role' | 'status'>>,
  ): Promise<UserDetail | null>;
  /**
   * updateUser that refuses (null) when the change would leave no active admin: the other active
   * admins are recounted inside the one conditional UPDATE. Use it for demotion and suspension.
   */
  updateUserKeepingAdmin(
    id: Id,
    patch: Partial<Pick<UserDetail, 'role' | 'status'>>,
  ): Promise<UserDetail | null>;
  deleteUser(id: Id): Promise<void>;
  /** Deletes the user unless they are the last active admin (one conditional DELETE). */
  deleteUserKeepingAdmin(id: Id): Promise<boolean>;
  deleteSessionsOfUser(id: Id): Promise<void>;
  countActiveAdmins(): Promise<number>;

  insertInstanceInvite(input: NewInstanceInvite): Promise<InstanceInviteRecord>;
  getInstanceInvite(id: Id): Promise<InstanceInviteRecord | null>;
  findInstanceInviteByTokenHash(tokenHash: string): Promise<InstanceInviteRecord | null>;
  /** Newest first. */
  listInstanceInvites(): Promise<InstanceInviteRecord[]>;
  /**
   * Uses the invite once, atomically (a single conditional UPDATE): not revoked, not expired,
   * uses left and, when the invite is bound to an email, the same address. null otherwise.
   */
  consumeInstanceInvite(
    id: Id,
    input: { at: Date; email: string },
  ): Promise<InstanceInviteRecord | null>;
  revokeInstanceInvite(id: Id, at: Date): Promise<InstanceInviteRecord | null>;

  getOrg(actorId: Id): Promise<OrgRecord | null>;
  updateOrg(actorId: Id, patch: { showPostAuthor?: boolean }): Promise<void>;
  updateActorProfile(
    actorId: Id,
    patch: {
      handle?: string;
      displayName?: string;
      summary?: string | null;
      avatarAssetId?: Id | null;
    },
  ): Promise<void>;
  updateOrgMemberRole(orgActorId: Id, userId: Id, role: OrgRole): Promise<void>;
  /**
   * Changes the role unless that takes away the org's last owner: the other owners are recounted
   * inside the one conditional UPDATE. False when refused or when the member is gone.
   */
  updateOrgMemberRoleKeepingOwner(orgActorId: Id, userId: Id, role: OrgRole): Promise<boolean>;
  removeOrgMember(orgActorId: Id, userId: Id): Promise<void>;
  /** Removes the member unless they are the org's last owner (one conditional DELETE). */
  removeOrgMemberKeepingOwner(orgActorId: Id, userId: Id): Promise<boolean>;
  countOrgOwners(orgActorId: Id): Promise<number>;

  insertOrgInvitation(input: NewOrgInvitation): Promise<OrgInvitationRecord>;
  getOrgInvitation(id: Id): Promise<OrgInvitationRecord | null>;
  listOrgInvitations(orgActorId: Id, status?: OrgInvitationStatus): Promise<OrgInvitationRecord[]>;
  /** Pending, unexpired invitations addressed to the user. */
  listPendingInvitationsForUser(userId: Id, at: Date): Promise<OrgInvitationRecord[]>;
  /**
   * Binds pending org invitations to a newly registered user through the instance invite whose
   * token they signed up with (never by email alone: addresses are not verified).
   */
  attachOrgInvitationsByInstanceInvite(
    instanceInviteId: Id,
    userId: Id,
  ): Promise<OrgInvitationRecord[]>;
  /** Moves a pending invitation to a final status; null when it was no longer pending. */
  resolveOrgInvitation(
    id: Id,
    status: Exclude<OrgInvitationStatus, 'pending'>,
    at: Date,
  ): Promise<OrgInvitationRecord | null>;
}
