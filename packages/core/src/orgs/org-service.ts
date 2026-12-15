import { issueInstanceInvite } from '../admin/admin-service.ts';
import type { OrgInvitationRecord, OrgRecord } from '../admin/repository.ts';
import type { Id, OrgRole } from '../domain.ts';
import { DomainError, forbidden, notFound } from '../errors.ts';
import { NotificationService } from '../notifications/notification-service.ts';
import type { Principal } from '../principal.ts';
import type { ActorRecord, BlogRecord, OrgMemberRecord } from '../repository.ts';
import { audit } from '../services/audit.ts';
import type { ServiceContext } from '../services/context.ts';
import { getBlogAccess, requireSessionPrincipal } from '../services/permissions.ts';
import { isValidHandle } from '../util.ts';

export const ORG_INVITATION_TTL_DAYS = 14;

const RANK: Record<OrgRole, number> = { owner: 4, admin: 3, editor: 2, author: 1 };

const lastOwner = () =>
  new DomainError('invalid_state', 'an org needs at least one owner', { reason: 'last_owner' });

export interface OrgSettings {
  blogId: Id;
  actorId: Id;
  handle: string;
  displayName: string;
  summary: string | null;
  avatarAssetId: Id | null;
  avatarUrl: string | null;
  showPostAuthor: boolean;
}

export interface OrgView {
  org: OrgSettings;
  myRole: OrgRole;
  members: OrgMemberRecord[];
  /** Only for owners and admins. */
  invitations: OrgInvitationRecord[] | null;
}

export interface OrgSettingsUpdate {
  handle?: string;
  displayName?: string;
  summary?: string | null;
  avatarAssetId?: Id | null;
  showPostAuthor?: boolean;
}

export interface InviteToOrgResult {
  invitation: OrgInvitationRecord;
  /** The address is not registered: share this sign-up link (instance invite). */
  signupPath: string | null;
}

export interface MyInvitation {
  invitation: OrgInvitationRecord;
  org: { handle: string; displayName: string; blogId: Id | null };
}

/**
 * Who may change whom: owners can do anything; admins manage editors and authors and may grant
 * up to admin. Nobody else manages members.
 */
export function canManageMember(actor: OrgRole, target: OrgRole, nextRole?: OrgRole): boolean {
  if (actor === 'owner') return true;
  if (actor !== 'admin') return false;
  if (RANK[target] >= RANK.admin) return false;
  return nextRole === undefined || RANK[nextRole] <= RANK.admin;
}

/** Org settings, members and consent-based invitations (same-instance orgs, design §3). */
export class OrgService {
  readonly #ctx: ServiceContext;
  readonly #notifications: NotificationService;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
    this.#notifications = new NotificationService(ctx);
  }

  async get(principal: Principal, blogId: Id): Promise<OrgView> {
    const { repo } = this.#ctx;
    const loaded = await this.#load(blogId);
    const role = await this.#roleOf(loaded, principal);
    if (!role) throw notFound('org');
    const [members, invitations] = await Promise.all([
      repo.listOrgMembers(loaded.actor.id),
      RANK[role] >= RANK.admin ? repo.listOrgInvitations(loaded.actor.id, 'pending') : null,
    ]);
    return { org: await this.#settings(loaded), myRole: role, members, invitations };
  }

  async update(principal: Principal, blogId: Id, patch: OrgSettingsUpdate): Promise<OrgSettings> {
    requireSessionPrincipal(principal, 'changing org settings');
    const { repo } = this.#ctx;
    const loaded = await this.#load(blogId);
    const role = await this.#requireRole(loaded, principal, 'admin');
    if (patch.handle !== undefined && patch.handle !== loaded.actor.handle) {
      if (role !== 'owner') throw forbidden('only owners can change the handle');
      if (!isValidHandle(patch.handle)) {
        throw new DomainError('validation', 'invalid handle', { field: 'handle' });
      }
    }
    const displayName = patch.displayName?.trim();
    if (patch.displayName !== undefined && !displayName) {
      throw new DomainError('validation', 'displayName must not be empty');
    }
    if (patch.avatarAssetId != null) {
      const asset = await repo.getAsset(patch.avatarAssetId);
      if (!asset || asset.blogId !== loaded.blog.id || asset.status !== 'ready') {
        throw new DomainError('validation', 'avatar must be a ready image of this blog');
      }
      if (!asset.mime.startsWith('image/')) {
        throw new DomainError('validation', 'avatar must be an image');
      }
    }
    await repo.updateActorProfile(loaded.actor.id, {
      ...(patch.handle !== undefined && { handle: patch.handle }),
      ...(displayName && { displayName }),
      ...(patch.summary !== undefined && { summary: patch.summary?.trim() || null }),
      ...(patch.avatarAssetId !== undefined && { avatarAssetId: patch.avatarAssetId }),
    });
    await repo.updateOrg(loaded.actor.id, {
      ...(patch.showPostAuthor !== undefined && { showPostAuthor: patch.showPostAuthor }),
    });
    await audit(this.#ctx, principal, {
      blogId: loaded.blog.id,
      action: 'org.update',
      targetType: 'org',
      targetId: loaded.actor.id,
      metadata: { ...patch },
    });
    return this.#settings(await this.#load(blogId));
  }

  /** Invites an existing user (by id or email) or an unregistered email address. */
  async invite(
    principal: Principal,
    blogId: Id,
    input: { userId?: Id; email?: string; role: OrgRole },
  ): Promise<InviteToOrgResult> {
    requireSessionPrincipal(principal, 'inviting members');
    const { repo, clock } = this.#ctx;
    const loaded = await this.#load(blogId);
    const role = await this.#requireRole(loaded, principal, 'admin');
    if (!canManageMember(role, 'author', input.role)) {
      throw forbidden(`${role} cannot invite as ${input.role}`);
    }
    const email = input.email?.trim().toLowerCase() || null;
    const user = input.userId
      ? await repo.getUser(input.userId)
      : email
        ? await repo.findUserByEmail(email)
        : null;
    if (input.userId && !user) throw notFound('user');
    if (!user && !email) throw new DomainError('validation', 'userId or email is required');

    const pending = await repo.listOrgInvitations(loaded.actor.id, 'pending');
    const now = clock.now();
    const live = pending.filter((i) => i.expiresAt.getTime() > now.getTime());
    if (user) {
      if (await repo.getOrgRole(loaded.actor.id, user.id)) {
        throw new DomainError('conflict', 'already a member', { reason: 'already_member' });
      }
      if (live.some((i) => i.invitedUserId === user.id)) {
        throw new DomainError('conflict', 'already invited', { reason: 'already_invited' });
      }
    } else if (live.some((i) => i.email === email)) {
      throw new DomainError('conflict', 'already invited', { reason: 'already_invited' });
    }

    const expiresAt = new Date(now.getTime() + ORG_INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
    let signupPath: string | null = null;
    let instanceInviteId: Id | null = null;
    if (!user) {
      // The invitation reaches the new account only through this token (even in open mode),
      // because sign-up email addresses are not verified.
      const created = await issueInstanceInvite(this.#ctx, principal.userId, {
        source: 'org',
        email,
        role: 'member',
        maxUses: 1,
        expiresInHours: ORG_INVITATION_TTL_DAYS * 24,
        note: `org:${loaded.actor.handle}`,
      });
      signupPath = created.path;
      instanceInviteId = created.invite.id;
    }
    const invitation = await repo.insertOrgInvitation({
      orgActorId: loaded.actor.id,
      email: user ? null : email,
      invitedUserId: user?.id ?? null,
      role: input.role,
      invitedByUserId: principal.userId,
      instanceInviteId,
      expiresAt,
    });
    if (user) {
      await this.#notifications.notify({
        userIds: [user.id],
        kind: 'org_invitation',
        actorUserId: principal.userId,
        blogId: loaded.blog.id,
        subjectType: 'org_invitation',
        subjectId: invitation.id,
        data: {
          orgHandle: loaded.actor.handle,
          orgName: loaded.actor.displayName,
          role: input.role,
        },
      });
    }
    await audit(this.#ctx, principal, {
      blogId: loaded.blog.id,
      action: 'org.invite',
      targetType: user ? 'user' : 'email',
      targetId: user?.id ?? email,
      metadata: { role: input.role, invitationId: invitation.id },
    });
    return { invitation, signupPath };
  }

  async revokeInvitation(principal: Principal, blogId: Id, invitationId: Id): Promise<void> {
    requireSessionPrincipal(principal, 'revoking invitations');
    const { repo, clock } = this.#ctx;
    const loaded = await this.#load(blogId);
    await this.#requireRole(loaded, principal, 'admin');
    const invitation = await repo.getOrgInvitation(invitationId);
    if (!invitation || invitation.orgActorId !== loaded.actor.id) throw notFound('invitation');
    const resolved = await repo.resolveOrgInvitation(invitationId, 'revoked', clock.now());
    if (!resolved) throw new DomainError('invalid_state', 'invitation is no longer pending');
    if (invitation.instanceInviteId) {
      await repo.revokeInstanceInvite(invitation.instanceInviteId, clock.now());
    }
    await audit(this.#ctx, principal, {
      blogId: loaded.blog.id,
      action: 'org.revoke_invitation',
      targetType: 'org_invitation',
      targetId: invitationId,
    });
  }

  async listMyInvitations(principal: Principal): Promise<MyInvitation[]> {
    const { repo, clock } = this.#ctx;
    const invitations = await repo.listPendingInvitationsForUser(principal.userId, clock.now());
    const actors = new Map(
      (await repo.getActors([...new Set(invitations.map((i) => i.orgActorId))])).map((a) => [
        a.id,
        a,
      ]),
    );
    const blogs = await repo.listBlogsByActorIds([...actors.keys()]);
    return invitations.flatMap((invitation) => {
      const actor = actors.get(invitation.orgActorId);
      if (!actor) return [];
      const blog = blogs.find((b) => b.actorId === actor.id);
      return [
        {
          invitation,
          org: { handle: actor.handle, displayName: actor.displayName, blogId: blog?.id ?? null },
        },
      ];
    });
  }

  async respond(
    principal: Principal,
    invitationId: Id,
    accept: boolean,
  ): Promise<{ status: 'accepted' | 'declined'; blogId: Id | null }> {
    requireSessionPrincipal(principal, 'answering invitations');
    const { repo, clock } = this.#ctx;
    const invitation = await repo.getOrgInvitation(invitationId);
    if (!invitation || invitation.invitedUserId !== principal.userId) throw notFound('invitation');
    if (invitation.status !== 'pending') {
      throw new DomainError('invalid_state', 'invitation is no longer pending');
    }
    if (invitation.expiresAt.getTime() <= clock.now().getTime()) {
      throw new DomainError('gone', 'invitation has expired', { reason: 'expired' });
    }
    const resolved = await repo.resolveOrgInvitation(
      invitationId,
      accept ? 'accepted' : 'declined',
      clock.now(),
    );
    if (!resolved) throw new DomainError('invalid_state', 'invitation is no longer pending');
    const blog = await repo.getBlogByActorId(invitation.orgActorId);
    if (accept) {
      const current = await repo.getOrgRole(invitation.orgActorId, principal.userId);
      if (!current || RANK[invitation.role] > RANK[current]) {
        await repo.addOrgMember({
          orgActorId: invitation.orgActorId,
          userId: principal.userId,
          role: invitation.role,
        });
      }
      if (invitation.invitedByUserId) {
        const org = await repo.getActor(invitation.orgActorId);
        await this.#notifications.notify({
          userIds: [invitation.invitedByUserId],
          kind: 'org_invitation_accepted',
          actorUserId: principal.userId,
          blogId: blog?.id ?? null,
          subjectType: 'org',
          subjectId: invitation.orgActorId,
          data: { orgHandle: org?.handle ?? null, role: invitation.role },
        });
      }
    }
    await audit(this.#ctx, principal, {
      blogId: blog?.id ?? null,
      action: accept ? 'org.accept_invitation' : 'org.decline_invitation',
      targetType: 'org_invitation',
      targetId: invitationId,
      metadata: { role: invitation.role },
    });
    return { status: accept ? 'accepted' : 'declined', blogId: blog?.id ?? null };
  }

  async changeRole(principal: Principal, blogId: Id, userId: Id, role: OrgRole): Promise<void> {
    requireSessionPrincipal(principal, 'changing member roles');
    const { repo } = this.#ctx;
    const loaded = await this.#load(blogId);
    const actorRole = await this.#requireRole(loaded, principal, 'author');
    const target = await repo.getOrgRole(loaded.actor.id, userId);
    if (!target) throw notFound('member');
    if (target === role) return;
    const self = userId === principal.userId;
    // Members may step down themselves; everything else needs a manager above the target.
    const allowed = self ? RANK[role] < RANK[target] : canManageMember(actorRole, target, role);
    if (!allowed) throw forbidden(`${actorRole} cannot change ${target} to ${role}`);
    if (target === 'owner') await this.#assertNotLastOwner(loaded.actor.id);
    // Recounted in the UPDATE itself: two owners stepping down at once cannot both pass.
    if (!(await repo.updateOrgMemberRoleKeepingOwner(loaded.actor.id, userId, role))) {
      throw await this.#refusal(loaded.actor.id, userId);
    }
    await audit(this.#ctx, principal, {
      blogId: loaded.blog.id,
      action: 'org.change_role',
      targetType: 'user',
      targetId: userId,
      metadata: { from: target, to: role },
    });
  }

  async removeMember(principal: Principal, blogId: Id, userId: Id): Promise<void> {
    requireSessionPrincipal(principal, 'removing members');
    const { repo } = this.#ctx;
    const loaded = await this.#load(blogId);
    const self = userId === principal.userId;
    const actorRole = await this.#requireRole(loaded, principal, self ? 'author' : 'admin');
    const target = await repo.getOrgRole(loaded.actor.id, userId);
    if (!target) throw notFound('member');
    if (!self && !canManageMember(actorRole, target)) {
      throw forbidden(`${actorRole} cannot remove ${target}`);
    }
    if (target === 'owner') await this.#assertNotLastOwner(loaded.actor.id);
    if (!(await repo.removeOrgMemberKeepingOwner(loaded.actor.id, userId))) {
      throw await this.#refusal(loaded.actor.id, userId);
    }
    await audit(this.#ctx, principal, {
      blogId: loaded.blog.id,
      action: self ? 'org.leave' : 'org.remove_member',
      targetType: 'user',
      targetId: userId,
      metadata: { role: target },
    });
  }

  leave(principal: Principal, blogId: Id): Promise<void> {
    return this.removeMember(principal, blogId, principal.userId);
  }

  async #assertNotLastOwner(orgActorId: Id): Promise<void> {
    if ((await this.#ctx.repo.countOrgOwners(orgActorId)) <= 1) throw lastOwner();
  }

  /** Why a guarded change touched no row: the member left meanwhile, or the last owner stays. */
  async #refusal(orgActorId: Id, userId: Id): Promise<DomainError> {
    const role = await this.#ctx.repo.getOrgRole(orgActorId, userId);
    return role ? lastOwner() : notFound('member');
  }

  async #load(blogId: Id): Promise<{ blog: BlogRecord; actor: ActorRecord; org: OrgRecord }> {
    const { repo } = this.#ctx;
    const blog = await repo.getBlog(blogId);
    if (!blog) throw notFound('org');
    const actor = await repo.getActor(blog.actorId);
    if (!actor) throw notFound('org');
    if (actor.kind !== 'org') throw new DomainError('invalid_state', 'not an org blog');
    const org = await repo.getOrg(actor.id);
    if (!org) throw notFound('org');
    return { blog, actor, org };
  }

  async #roleOf(loaded: { blog: BlogRecord }, principal: Principal): Promise<OrgRole | null> {
    const access = await getBlogAccess(this.#ctx.repo, loaded.blog, principal.userId);
    return access.role === null ? null : (access.role as OrgRole);
  }

  async #requireRole(
    loaded: { blog: BlogRecord },
    principal: Principal,
    min: OrgRole,
  ): Promise<OrgRole> {
    const role = await this.#roleOf(loaded, principal);
    if (!role) throw notFound('org');
    if (RANK[role] < RANK[min]) throw forbidden(`${min} role required`);
    return role;
  }

  async #settings(loaded: {
    blog: BlogRecord;
    actor: ActorRecord;
    org: OrgRecord;
  }): Promise<OrgSettings> {
    const { repo } = this.#ctx;
    const avatar = loaded.org.avatarAssetId ? await repo.getAsset(loaded.org.avatarAssetId) : null;
    return {
      blogId: loaded.blog.id,
      actorId: loaded.actor.id,
      handle: loaded.actor.handle,
      displayName: loaded.actor.displayName,
      summary: loaded.actor.summary,
      avatarAssetId: loaded.org.avatarAssetId,
      avatarUrl: avatar && avatar.status === 'ready' ? `/media/${avatar.r2Key}` : null,
      showPostAuthor: loaded.org.showPostAuthor,
    };
  }
}
