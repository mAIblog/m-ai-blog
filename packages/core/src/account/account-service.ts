import type { Id, OrgRole } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import type { Principal } from '../principal.ts';
import type { ActorRecord, BlogRecord } from '../repository.ts';
import type { ServiceContext } from '../services/context.ts';
import { requireSessionPrincipal, type BlogRole } from '../services/permissions.ts';
import { randomHex, sha256Hex } from '../util.ts';

/** How long the link of the confirmation email (re-authentication by email) stays valid. */
export const ACCOUNT_DELETION_TOKEN_TTL_SECONDS = 30 * 60;

const tokenKey = (hash: string) => `account-delete:${hash}`;

/**
 * What happens to one blog when the account goes:
 * - delete: the user's own blog, or an org blog where the user is the only member.
 * - leave: an org blog that has another owner (or where the user is not an owner).
 * - transfer_required: the user is the only owner of an org with other members.
 */
export type AccountBlogOutcome = 'delete' | 'leave' | 'transfer_required';

export interface AccountDeletionBlog {
  blogId: Id;
  actorId: Id;
  kind: 'user' | 'org';
  handle: string;
  title: string;
  role: BlogRole;
  outcome: AccountBlogOutcome;
  /** Posts that are not deleted (drafts included). */
  postCount: number;
}

export type AccountDeletionBlocker =
  | { reason: 'last_admin' }
  | { reason: 'sole_owner'; blogId: Id; handle: string };

export interface AccountDeletionPlan {
  blogs: AccountDeletionBlog[];
  /** Empty when the account can be deleted. */
  blockers: AccountDeletionBlocker[];
  /**
   * What the user types to confirm: the handle of their own blog, or their email address when
   * they have no blog of their own.
   */
  confirmation: { kind: 'handle' | 'email'; value: string };
}

export interface AccountDeletionResult {
  deletedBlogs: Array<{ handle: string; kind: 'user' | 'org' }>;
  leftOrgs: Array<{ handle: string }>;
}

export interface DeleteAccountOptions {
  /**
   * Runs once every check passed, before anything is deleted (the server revokes agent
   * connections here). A failure stops the deletion.
   */
  beforeDelete?: () => Promise<void>;
}

const normalizeConfirmation = (value: string): string =>
  value.trim().replace(/^@/, '').toLowerCase();

/**
 * Account deletion (design §3.1). Re-authentication is the caller's job (the server checks the
 * password, a fresh sign-in or the emailed token); this service decides what goes, refuses
 * while the user is the instance's last admin or the only owner of an org with other members,
 * and deletes.
 */
export class AccountService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  async plan(principal: Principal): Promise<AccountDeletionPlan> {
    requireSessionPrincipal(principal, 'deleting an account');
    const { repo } = this.#ctx;
    const user = await repo.getUserDetail(principal.userId);
    if (!user) throw notFound('user');

    const blogs: AccountDeletionBlog[] = [];
    const own = await repo.findActorByUserId(user.id);
    if (own) {
      const blog = await repo.getBlogByActorId(own.id);
      if (blog) blogs.push(await this.#entry(blog, own, 'owner', 'delete'));
    }
    const memberships = await repo.listOrgMemberships(user.id);
    const orgActors = await repo.getActors(memberships.map((m) => m.orgActorId));
    const orgBlogs = await repo.listBlogsByActorIds(orgActors.map((a) => a.id));
    for (const membership of memberships) {
      const actor = orgActors.find((a) => a.id === membership.orgActorId);
      const blog = orgBlogs.find((b) => b.actorId === membership.orgActorId);
      if (!actor || !blog) continue;
      blogs.push(
        await this.#entry(
          blog,
          actor,
          membership.role,
          await this.#orgOutcome(membership.role, actor.id),
        ),
      );
    }

    const blockers: AccountDeletionBlocker[] = [];
    if (
      user.role === 'admin' &&
      user.status === 'active' &&
      (await repo.countActiveAdmins()) <= 1
    ) {
      blockers.push({ reason: 'last_admin' });
    }
    for (const blog of blogs) {
      if (blog.outcome === 'transfer_required') {
        blockers.push({ reason: 'sole_owner', blogId: blog.blogId, handle: blog.handle });
      }
    }

    const personal = blogs.find((b) => b.kind === 'user');
    return {
      blogs,
      blockers,
      confirmation: personal
        ? { kind: 'handle', value: personal.handle }
        : { kind: 'email', value: user.email },
    };
  }

  /**
   * Issues the one-time token of the confirmation email (re-authentication for accounts that
   * cannot use a password or a passkey). Only its hash is stored, bound to the user.
   */
  async issueDeletionToken(principal: Principal): Promise<{ token: string; email: string }> {
    requireSessionPrincipal(principal, 'deleting an account');
    const { repo, kv } = this.#ctx;
    if (!kv) {
      throw new DomainError('invalid_state', 'confirmation by email is not available', {
        reason: 'email_confirmation_unavailable',
      });
    }
    const user = await repo.getUserDetail(principal.userId);
    if (!user) throw notFound('user');
    const token = randomHex(32);
    await kv.put(tokenKey(await sha256Hex(token)), user.id, {
      expirationTtl: ACCOUNT_DELETION_TOKEN_TTL_SECONDS,
    });
    return { token, email: user.email };
  }

  /** Uses up a token from the confirmation email; true only for the user it was issued to. */
  async consumeDeletionToken(principal: Principal, token: string): Promise<boolean> {
    const { kv } = this.#ctx;
    if (!kv || !/^[0-9a-f]{64}$/.test(token)) return false;
    const key = tokenKey(await sha256Hex(token));
    const owner = await kv.get(key);
    if (owner !== principal.userId) return false;
    await kv.delete(key);
    return true;
  }

  async deleteAccount(
    principal: Principal,
    input: { confirmation: string },
    options: DeleteAccountOptions = {},
  ): Promise<AccountDeletionResult> {
    const plan = await this.plan(principal);
    if (plan.blockers.length > 0) {
      throw new DomainError('invalid_state', 'the account cannot be deleted yet', {
        reason: plan.blockers[0]!.reason,
        blockers: plan.blockers,
      });
    }
    if (
      normalizeConfirmation(input.confirmation) !== normalizeConfirmation(plan.confirmation.value)
    ) {
      throw new DomainError('validation', 'the confirmation does not match', {
        reason: 'confirmation_mismatch',
      });
    }
    await options.beforeDelete?.();

    const { repo, clock, hooks } = this.#ctx;
    const userId = principal.userId;
    await this.#retractFollows(userId);
    // Scheduled posts the user approved wait for another approver instead.
    await repo.withdrawApprovalsOf(userId, clock.now());

    const result: AccountDeletionResult = { deletedBlogs: [], leftOrgs: [] };
    let deletedPosts = 0;
    for (const entry of plan.blogs) {
      if (entry.outcome === 'leave') {
        await repo.removeOrgMember(entry.actorId, userId);
        await repo.insertAudit({
          blogId: entry.blogId,
          actorUserId: userId,
          agentClientId: null,
          action: 'org.leave',
          targetType: 'user',
          targetId: null,
          metadata: { role: entry.role, reason: 'account_deleted' },
        });
        result.leftOrgs.push({ handle: entry.handle });
        continue;
      }
      const blog = await repo.getBlog(entry.blogId);
      const actor = await repo.getActor(entry.actorId);
      if (!blog || !actor) continue;
      const federatedPostIds = await repo.listFederatedPostIds(blog.id);
      // Images first: when R2 fails nothing else is gone yet, and a retry starts over.
      if (this.#ctx.blobs) {
        for (const asset of await repo.listAssets(blog.id)) {
          await this.#ctx.blobs.delete(asset.r2Key);
        }
      }
      // Reports about the blog stay for the admins without the deleted content (design §7.6).
      await repo.closeReportsOfDeletedBlog(blog.id, clock.now());
      await repo.purgeActor(actor.id, blog.id);
      deletedPosts += entry.postCount;
      result.deletedBlogs.push({ handle: entry.handle, kind: entry.kind });
      // Federation plugins retract the delivered posts and the actor itself (Delete).
      await hooks.emit('blog:afterDelete', {
        blog,
        actor,
        federatedPostIds,
        reason: 'account_deleted',
      });
    }

    // Kept without anything that identifies the person (design §3.1): the user's other audit
    // rows lose their actor through the foreign key, this one never had it.
    await repo.insertAudit({
      blogId: null,
      actorUserId: null,
      agentClientId: null,
      action: 'account.delete',
      targetType: 'account',
      targetId: null,
      metadata: {
        deletedBlogs: result.deletedBlogs.length,
        leftOrgs: result.leftOrgs.length,
        deletedPosts,
      },
    });
    // Sessions, sign-in methods (password, GitHub, passkeys), notifications, follows and org
    // memberships go with the user row (ON DELETE CASCADE).
    await repo.forgetModerationUser(userId);
    await repo.deleteUser(userId);
    return result;
  }

  /** Remote actors the user follows hear an Undo(Follow) while the actor and its keys exist. */
  async #retractFollows(userId: Id): Promise<void> {
    const { repo, federation } = this.#ctx;
    if (!federation) return;
    const follower = await repo.findActorByUserId(userId);
    if (!follower) return;
    for (const follow of await repo.listFollowsByUser(userId)) {
      if (!follow.remoteActorId) continue;
      const target = await repo.getRemoteActor(follow.remoteActorId);
      if (!target) continue;
      try {
        await federation.sendUnfollow({ follower, target, activityUri: follow.activityUri });
      } catch (error) {
        console.error('undo follow delivery failed', error);
      }
    }
  }

  async #orgOutcome(role: OrgRole, orgActorId: Id): Promise<AccountBlogOutcome> {
    const { repo } = this.#ctx;
    const members = await repo.listOrgMembers(orgActorId);
    if (members.length <= 1) return 'delete';
    if (role !== 'owner') return 'leave';
    return (await repo.countOrgOwners(orgActorId)) > 1 ? 'leave' : 'transfer_required';
  }

  async #entry(
    blog: BlogRecord,
    actor: ActorRecord,
    role: BlogRole,
    outcome: AccountBlogOutcome,
  ): Promise<AccountDeletionBlog> {
    return {
      blogId: blog.id,
      actorId: actor.id,
      kind: actor.kind,
      handle: actor.handle,
      title: blog.title,
      role,
      outcome,
      postCount: await this.#ctx.repo.countPostsOfBlog(blog.id),
    };
  }
}
