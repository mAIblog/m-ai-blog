import type { Id, OrgRole } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import type { Principal } from '../principal.ts';
import type { FollowRecord } from '../follow/repository.ts';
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
  /**
   * Clean-up after the account was deleted that failed (logged): 'audit', 'images',
   * 'federation', 'unfollow', 'agent_connections'. Empty when everything went through.
   */
  incomplete: AccountCleanupStep[];
}

export type AccountCleanupStep =
  | 'audit'
  | 'images'
  | 'federation'
  | 'unfollow'
  | 'agent_connections';

export interface DeleteAccountOptions {
  /**
   * Re-authentication. Runs once the plan and the confirmation passed and before anything
   * changes; a failure stops the deletion with nothing changed.
   */
  authorize?: () => Promise<void>;
  /**
   * Runs after the account is gone (the server revokes agent connections here). A failure is
   * reported in `incomplete`, the deletion itself stands.
   */
  afterDelete?: () => Promise<void>;
}

const blocked = (blockers: AccountDeletionBlocker[]) =>
  new DomainError('invalid_state', 'the account cannot be deleted yet', {
    reason: blockers[0]!.reason,
    blockers,
  });

/** A blog that goes with the account, with what the clean-up after the deletion needs. */
interface PurgedBlog {
  entry: AccountDeletionBlog;
  blog: BlogRecord;
  actor: ActorRecord;
  federatedPostIds: Id[];
  assetKeys: string[];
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
    if (plan.blockers.length > 0) throw blocked(plan.blockers);
    if (
      normalizeConfirmation(input.confirmation) !== normalizeConfirmation(plan.confirmation.value)
    ) {
      throw new DomainError('validation', 'the confirmation does not match', {
        reason: 'confirmation_mismatch',
      });
    }
    // Nothing changes before the user proved it is them.
    await options.authorize?.();

    const { repo, clock, federation } = this.#ctx;
    const userId = principal.userId;
    // What the steps after the deletion need, read while the rows still exist.
    const follower = federation ? await repo.findActorByUserId(userId) : null;
    const follows = follower ? await repo.listFollowsByUser(userId) : [];
    const purged: PurgedBlog[] = [];
    for (const entry of plan.blogs) {
      if (entry.outcome !== 'delete') continue;
      const blog = await repo.getBlog(entry.blogId);
      const actor = await repo.getActor(entry.actorId);
      if (!blog || !actor) continue;
      purged.push({
        entry,
        blog,
        actor,
        federatedPostIds: await repo.listFederatedPostIds(blog.id),
        assetKeys: (await repo.listAssets(blog.id)).map((asset) => asset.r2Key),
      });
    }

    // The plan was read earlier: another admin or co-owner may be leaving at the same moment.
    // One batch (one transaction) deletes everything in the database, and each of its
    // statements recounts the admins and the owners itself (design §7.4.1). When that check
    // fails nothing changed, and nothing outside the database has happened yet.
    const deleted = await repo.deleteAccountGuarded({
      userId,
      purge: purged.map(({ blog, actor }) => ({
        actorId: actor.id,
        blogId: blog.id,
        org: actor.kind === 'org',
      })),
      at: clock.now(),
    });
    if (!deleted) {
      const now = await this.plan(principal);
      if (now.blockers.length > 0) throw blocked(now.blockers);
      throw new DomainError('conflict', 'the account changed while it was being deleted', {
        reason: 'account_changed',
      });
    }

    // The account is gone. What follows reaches outside the database; a failing step is
    // logged and reported, and the others still run.
    const result: AccountDeletionResult = {
      deletedBlogs: purged.map(({ entry }) => ({ handle: entry.handle, kind: entry.kind })),
      leftOrgs: plan.blogs.filter((b) => b.outcome === 'leave').map((b) => ({ handle: b.handle })),
      incomplete: [],
    };
    const step = async (name: AccountCleanupStep, run: () => Promise<void>) => {
      try {
        await run();
      } catch (error) {
        console.error(`account deletion: ${name} failed`, error);
        if (!result.incomplete.includes(name)) result.incomplete.push(name);
      }
    };
    await step('audit', () => this.#auditDeletion(plan, purged));
    for (const blog of purged) {
      const { blobs, hooks } = this.#ctx;
      if (blobs) {
        await step('images', async () => {
          for (const key of blog.assetKeys) await blobs.delete(key);
        });
      }
      // Federation plugins retract the delivered posts and the actor itself (Delete).
      await step('federation', () =>
        hooks.emit('blog:afterDelete', {
          blog: blog.blog,
          actor: blog.actor,
          federatedPostIds: blog.federatedPostIds,
          reason: 'account_deleted',
        }),
      );
    }
    // After blog:afterDelete: the plugin signs for a deleted actor with the keys it kept.
    if (follower) {
      await step('unfollow', () => this.#retractFollows(follower, follows));
    }
    if (options.afterDelete) await step('agent_connections', options.afterDelete);
    return result;
  }

  /**
   * Leaving an org is recorded in that org's log; the deletion itself is kept without anything
   * that identifies the person (design §3.1). The user row is gone, so neither has an actor.
   */
  async #auditDeletion(plan: AccountDeletionPlan, purged: PurgedBlog[]): Promise<void> {
    const { repo } = this.#ctx;
    for (const entry of plan.blogs) {
      if (entry.outcome !== 'leave') continue;
      await repo.insertAudit({
        blogId: entry.blogId,
        actorUserId: null,
        agentClientId: null,
        action: 'org.leave',
        targetType: 'user',
        targetId: null,
        metadata: { role: entry.role, reason: 'account_deleted' },
      });
    }
    await repo.insertAudit({
      blogId: null,
      actorUserId: null,
      agentClientId: null,
      action: 'account.delete',
      targetType: 'account',
      targetId: null,
      metadata: {
        deletedBlogs: purged.length,
        leftOrgs: plan.blogs.filter((b) => b.outcome === 'leave').length,
        deletedPosts: purged.reduce((n, p) => n + p.entry.postCount, 0),
      },
    });
  }

  /** Remote actors the user followed hear an Undo(Follow). */
  async #retractFollows(follower: ActorRecord, follows: FollowRecord[]): Promise<void> {
    const { repo, federation } = this.#ctx;
    if (!federation) return;
    let failed: unknown = null;
    for (const follow of follows) {
      if (!follow.remoteActorId) continue;
      const target = await repo.getRemoteActor(follow.remoteActorId);
      if (!target) continue;
      try {
        await federation.sendUnfollow({ follower, target, activityUri: follow.activityUri });
      } catch (error) {
        failed = error;
      }
    }
    if (failed) throw failed;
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
