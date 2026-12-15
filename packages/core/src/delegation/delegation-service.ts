import type { ChangeKind, EditGrantOperation, Id } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import type { Principal } from '../principal.ts';
import type { BlogRecord, PostRecord, RevisionRecord, SuggestionRecord } from '../repository.ts';
import { audit } from '../services/audit.ts';
import type { ServiceContext } from '../services/context.ts';
import {
  getBlogAccess,
  loadBlog,
  requireBlogCapability,
  requireSessionPrincipal,
  requireVerifiedEmail,
} from '../services/permissions.ts';
import type {
  ApproveResult,
  DelegateActor,
  PostService,
  PostWithRevision,
} from '../services/post-service.ts';
import type { SuggestionInput, SuggestionService } from '../services/suggestion-service.ts';
import {
  authorizeWithGrants,
  sameActorUri,
  type DelegatedAction,
  type DelegationDenyReason,
} from './authorize.ts';
import type { EditGrantRecord } from './repository.ts';

export const EDIT_GRANT_OPERATIONS: readonly EditGrantOperation[] = ['suggest', 'edit', 'publish'];
export const MAX_GRANT_DAYS = 365;
const MAX_ALLOWED_MEMBERS = 100;

export interface CreateGrantInput {
  /** Actor URI of the remote org (Group). */
  granteeActorUri: string;
  operations: EditGrantOperation[];
  expiresAt: Date;
  /** Member actor URIs; null or empty: every member of the org. */
  allowedMembers?: string[] | null;
}

/** What the transport (HTTP Signatures + member collection) established about a request. */
export interface VerifiedDelegation {
  /** Owner of the key that signed the request. */
  signerActorUri: string;
  /** Org the signer says it acts for. */
  orgActorUri: string;
  /** Whether that org's member collection lists the signer. */
  signerIsMember: boolean;
}

export interface DelegatedPost extends PostWithRevision {
  grant: EditGrantRecord;
}

const isHttpUrl = (value: string): boolean => {
  try {
    return /^https?:$/.test(new URL(value).protocol);
  } catch {
    return false;
  }
};

export const delegationDenied = (reason: DelegationDenyReason): DomainError =>
  new DomainError('forbidden', `delegated edit denied: ${reason}`, { reason });

/**
 * Edit grants for remote orgs and the edits made under them (design §7.1 - §7.3, option C).
 * The grant row on this server is the authority; the caller authenticates the request.
 */
export class DelegationService {
  readonly #ctx: ServiceContext;
  readonly #posts: PostService;
  readonly #suggestions: SuggestionService;

  constructor(ctx: ServiceContext, posts: PostService, suggestions: SuggestionService) {
    this.#ctx = ctx;
    this.#posts = posts;
    this.#suggestions = suggestions;
  }

  async #loadPost(postId: Id): Promise<PostRecord> {
    const post = await this.#ctx.repo.getPost(postId);
    if (!post || post.deletedAt) throw notFound('post');
    return post;
  }

  /** Granting may include publishing, so it needs approve rights; web session only. */
  async createGrant(
    principal: Principal,
    postId: Id,
    input: CreateGrantInput,
  ): Promise<EditGrantRecord> {
    requireSessionPrincipal(principal, 'granting edit access');
    const { repo, clock } = this.#ctx;
    const post = await this.#loadPost(postId);
    const blog = await loadBlog(repo, post.blogId);
    await requireBlogCapability(repo, blog, principal, 'approve');
    const operations = EDIT_GRANT_OPERATIONS.filter((op) => input.operations.includes(op));
    if (operations.length === 0 || operations.length !== new Set(input.operations).size) {
      throw new DomainError('validation', 'operations must be suggest, edit and / or publish', {
        field: 'operations',
      });
    }
    // A publish grant is an approval given in advance.
    if (operations.includes('publish')) {
      await requireVerifiedEmail(this.#ctx, principal.userId, 'granting publish access');
    }
    if (!isHttpUrl(input.granteeActorUri)) {
      throw new DomainError('validation', 'grantee must be an actor URL', { field: 'grantee' });
    }
    const now = clock.now().getTime();
    const expires = input.expiresAt.getTime();
    if (!(expires > now) || expires > now + MAX_GRANT_DAYS * 86_400_000) {
      throw new DomainError('validation', `expiry must be within ${MAX_GRANT_DAYS} days`, {
        field: 'expiresAt',
      });
    }
    const members = [...new Set(input.allowedMembers ?? [])];
    if (members.length > MAX_ALLOWED_MEMBERS || members.some((m) => !isHttpUrl(m))) {
      throw new DomainError('validation', 'allowed members must be actor URLs', {
        field: 'allowedMembers',
      });
    }
    const grant = await repo.insertEditGrant({
      blogId: blog.id,
      postId: post.id,
      granteeActorUri: new URL(input.granteeActorUri).href,
      operations,
      allowedMembers: members.length > 0 ? members.map((m) => new URL(m).href) : null,
      expiresAt: input.expiresAt,
      createdByUserId: principal.userId,
    });
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'grant.create',
      targetType: 'post',
      targetId: post.id,
      grantId: grant.id,
      metadata: {
        granteeActorUri: grant.granteeActorUri,
        operations,
        expiresAt: grant.expiresAt.toISOString(),
        allowedMembers: grant.allowedMembers,
      },
    });
    return grant;
  }

  async listGrants(principal: Principal, postId: Id): Promise<EditGrantRecord[]> {
    const { repo } = this.#ctx;
    const post = await this.#loadPost(postId);
    await requireBlogCapability(repo, await loadBlog(repo, post.blogId), principal, 'read_drafts');
    return repo.listEditGrantsByPost(post.id);
  }

  async getGrant(grantId: Id): Promise<EditGrantRecord | null> {
    return this.#ctx.repo.getEditGrant(grantId);
  }

  /**
   * A grant carries its creator's rights, so it only counts while the creator could still
   * create it: an active user with approve rights on the blog. Checked on every request,
   * since roles, membership and accounts change after a grant is made.
   */
  async grantorEligible(grant: EditGrantRecord, blog?: BlogRecord): Promise<boolean> {
    const { repo } = this.#ctx;
    if (!grant.createdByUserId) return false;
    const user = await repo.getUser(grant.createdByUserId);
    if (!user || user.status !== 'active') return false;
    const access = await getBlogAccess(repo, blog ?? (await loadBlog(repo, grant.blogId)), user.id);
    return access.capabilities.has('approve');
  }

  /** Immediate: the next delegated request is refused. Revoking twice is a no-op. */
  async revokeGrant(principal: Principal, grantId: Id): Promise<EditGrantRecord> {
    requireSessionPrincipal(principal, 'revoking edit access');
    const { repo, clock } = this.#ctx;
    const grant = await repo.getEditGrant(grantId);
    if (!grant) throw notFound('grant');
    await requireBlogCapability(repo, await loadBlog(repo, grant.blogId), principal, 'approve');
    const revoked = await repo.revokeEditGrant(grant.id, clock.now());
    if (!revoked) return (await repo.getEditGrant(grant.id)) ?? grant;
    await audit(this.#ctx, principal, {
      blogId: grant.blogId,
      action: 'grant.revoke',
      targetType: 'post',
      targetId: grant.postId,
      grantId: grant.id,
    });
    return revoked;
  }

  /** The org gives the grant back (design §7.1: either side may revoke). */
  async revokeGrantAsGrantee(grantId: Id, granteeActorUri: string): Promise<boolean> {
    const { repo, clock } = this.#ctx;
    const grant = await repo.getEditGrant(grantId);
    if (!grant || !sameActorUri(grant.granteeActorUri, granteeActorUri)) return false;
    const revoked = await repo.revokeEditGrant(grant.id, clock.now());
    if (!revoked) return false;
    await audit(this.#ctx, null, {
      blogId: grant.blogId,
      actorUri: granteeActorUri,
      action: 'grant.revoke',
      targetType: 'post',
      targetId: grant.postId,
      grantId: grant.id,
      metadata: { by: 'grantee' },
    });
    return true;
  }

  /**
   * Finds the grant that allows the request. Throws `not_found` for a missing post and
   * `forbidden` (details.reason = why) otherwise; refusals are audited.
   */
  async authorize(
    verified: VerifiedDelegation,
    request: { postId: Id; action: DelegatedAction; ifMatch?: string | null },
  ): Promise<{ post: PostRecord; grant: EditGrantRecord; delegate: DelegateActor }> {
    const { repo, clock } = this.#ctx;
    const post = await this.#loadPost(request.postId);
    const grants = await repo.listEditGrantsByPost(post.id);
    const asked = {
      postId: post.id,
      orgActorUri: verified.orgActorUri,
      signerActorUri: verified.signerActorUri,
      signerIsMember: verified.signerIsMember,
      action: request.action,
      ifMatch: request.ifMatch ?? null,
      now: clock.now(),
    };
    let decision = authorizeWithGrants(grants, asked);
    if (decision.allowed) {
      // Only grants whose creator still has the rights count; another one may cover the request.
      const blog = await loadBlog(repo, post.blogId);
      const backed: EditGrantRecord[] = [];
      for (const grant of grants) {
        if (await this.grantorEligible(grant, blog)) backed.push(grant);
      }
      decision = authorizeWithGrants(backed, asked);
      if (!decision.allowed) decision = { allowed: false, reason: 'grantor_lacks_permission' };
    }
    if (!decision.allowed || !decision.grant) {
      const reason = decision.allowed ? 'grant_mismatch' : decision.reason;
      await audit(this.#ctx, null, {
        blogId: post.blogId,
        actorUri: verified.signerActorUri,
        action: 'delegation.denied',
        targetType: 'post',
        targetId: post.id,
        metadata: { reason, action: request.action, orgActorUri: verified.orgActorUri },
      });
      throw delegationDenied(reason);
    }
    const { grant } = decision;
    return {
      post,
      grant,
      delegate: {
        actorUri: verified.signerActorUri,
        orgActorUri: grant.granteeActorUri,
        grantId: grant.id,
        grantedByUserId: grant.createdByUserId,
      },
    };
  }

  async getPost(verified: VerifiedDelegation, postId: Id): Promise<DelegatedPost> {
    const { grant } = await this.authorize(verified, { postId, action: 'read' });
    return { ...(await this.#posts.delegatedGet(postId)), grant };
  }

  /** If-Match names the head being edited; a stale one is a conflict (no revision is added). */
  async updateDraft(
    verified: VerifiedDelegation,
    postId: Id,
    input: { ifMatch: string | null; title?: string; bodyMd?: string; frontmatter?: unknown },
  ): Promise<PostWithRevision & { created: boolean; grant: EditGrantRecord }> {
    const { grant, delegate } = await this.authorize(verified, {
      postId,
      action: 'edit',
      ifMatch: input.ifMatch,
    });
    const result = await this.#posts.delegatedUpdateDraft(delegate, postId, {
      baseRevisionId: input.ifMatch as string,
      ...(input.title !== undefined && { title: input.title }),
      ...(input.bodyMd !== undefined && { bodyMd: input.bodyMd }),
      ...(input.frontmatter !== undefined && { frontmatter: input.frontmatter }),
    });
    return { ...result, grant };
  }

  async suggest(
    verified: VerifiedDelegation,
    postId: Id,
    input: { ifMatch: string | null; items: SuggestionInput[] },
  ): Promise<SuggestionRecord[]> {
    const { delegate } = await this.authorize(verified, {
      postId,
      action: 'suggest',
      ifMatch: input.ifMatch,
    });
    const revision = await this.#revisionOf(postId, input.ifMatch as string);
    return this.#suggestions.delegatedCreate(delegate, revision.id, input.items);
  }

  async requestReview(
    verified: VerifiedDelegation,
    postId: Id,
    input: {
      ifMatch: string | null;
      note?: string | null;
      changeNote?: string | null;
      changeKind?: ChangeKind | null;
    },
  ): Promise<PostRecord> {
    const { delegate } = await this.authorize(verified, {
      postId,
      action: 'request_review',
      ifMatch: input.ifMatch,
    });
    const { ifMatch, ...rest } = input;
    return this.#posts.delegatedRequestReview(delegate, postId, {
      revisionId: ifMatch as string,
      ...rest,
    });
  }

  async publish(
    verified: VerifiedDelegation,
    postId: Id,
    input: { ifMatch: string | null; changeNote?: string | null; changeKind?: ChangeKind | null },
  ): Promise<ApproveResult> {
    const { delegate } = await this.authorize(verified, {
      postId,
      action: 'publish',
      ifMatch: input.ifMatch,
    });
    const { ifMatch, ...rest } = input;
    return this.#posts.delegatedPublish(delegate, postId, {
      revisionId: ifMatch as string,
      ...rest,
    });
  }

  async #revisionOf(postId: Id, revisionId: Id): Promise<RevisionRecord> {
    const revision = await this.#ctx.repo.getRevision(revisionId);
    if (!revision || revision.postId !== postId) throw notFound('revision');
    return revision;
  }
}
