import type { ChangeKind, Id } from '../domain.ts';
import { DomainError, isDomainError, notFound } from '../errors.ts';
import { agentClientIdOf, agentPrincipal, type Principal } from '../principal.ts';
import type {
  AgentPolicyRecord,
  ApprovalRecord,
  BlogRecord,
  PostRecord,
  PostVisibility,
  RevisionRecord,
} from '../repository.ts';
import { contentHash, generateSlug, isReservedSlug, isValidSlug } from '../util.ts';
import { DEFAULT_AGENT_POLICY, evaluateAgentPolicy, topicsOf } from '../agent/policy.ts';
import { AGENT_QUOTA_WINDOW_MS, RateLimitError } from '../agent/quota.ts';
import { AgentQuotaService } from './agent-quota-service.ts';
import { NotificationService } from '../notifications/notification-service.ts';
import { audit } from './audit.ts';
import { htmlToSearchText } from '../search/query.ts';
import type { ServiceContext } from './context.ts';
import {
  approversOf,
  assertCanWritePost,
  getBlogAccess,
  loadBlog,
  requireBlogCapability,
  requireInstanceAdmin,
  requireSessionPrincipal,
  requireVerifiedEmail,
} from './permissions.ts';

/** Cloudflare Queues caps message delay at 12 hours; longer waits are re-enqueued. */
export const MAX_QUEUE_DELAY_SECONDS = 12 * 60 * 60;

/** Audit action of agent publishes; also the source of the daily quota. */
export const AGENT_PUBLISH_ACTION = 'post.agent_publish';
/** A reserved agent publish that failed afterwards; does not count against the quota. */
export const AGENT_PUBLISH_ABORTED_ACTION = 'post.agent_publish.aborted';
/** Audit action of a delivery expedited by an agent (MCP deliver_now); shares the daily quota. */
export const AGENT_DELIVER_NOW_ACTION = 'post.deliver_now';
export const AGENT_DELIVER_NOW_ABORTED_ACTION = 'post.deliver_now.aborted';
/** Agent actions counted against the agent policy's daily limit (agent rows only). */
export const AGENT_QUOTA_ACTIONS = [AGENT_PUBLISH_ACTION, AGENT_DELIVER_NOW_ACTION];

/** Seconds before a publish vetoed by a post:beforePublish gate is tried again. */
export const GATE_RETRY_SECONDS = 5 * 60;

/** deliver_now: the confirming call must come this long after the first one... */
export const DELIVER_NOW_MIN_WAIT_SECONDS = 30;
/** ...and no later than this. */
export const DELIVER_NOW_TTL_SECONDS = 10 * 60;
const DELIVER_NOW_KEY_PREFIX = 'deliver-now:';

interface DeliverNowTicket {
  postId: Id;
  revisionId: Id;
  clientId: string;
  userId: Id;
  issuedAt: number;
  usedAt: number | null;
}

export interface DraftContent {
  title: string;
  bodyMd: string;
  frontmatter?: unknown;
}

export interface CreateDraftInput extends DraftContent {
  blogId: Id;
  slug?: string;
}

export interface UpdateDraftInput extends Partial<DraftContent> {
  baseRevisionId: Id;
  /** Only while the post has never been published (public URLs stay stable). */
  slug?: string;
}

/** A verified member of a remote org acting under an edit grant (design §7.2 option C). */
export interface DelegateActor {
  /** Actor that signed the request. */
  actorUri: string;
  orgActorUri: string;
  grantId: Id;
  /** The local user who created the grant (records approvals of delegated publishes). */
  grantedByUserId: Id | null;
}

export interface ChangeMeta {
  changeNote?: string | null;
  changeKind?: ChangeKind | null;
}

export interface PostWithRevision {
  post: PostRecord;
  revision: RevisionRecord;
}

export interface PostSummary {
  post: PostRecord;
  title: string;
  excerpt: string | null;
}

export type PublishOutcome =
  | { status: 'published'; post: PostRecord; revision: RevisionRecord }
  | { status: 'not_due'; remainingSeconds: number }
  /** A post:beforePublish gate (plugin) vetoed the publish; the post stays scheduled. */
  | { status: 'blocked'; reason: string }
  | { status: 'skipped'; reason: string };

export type FederateOutcome =
  | { status: 'delivered'; post: PostRecord; revision: RevisionRecord }
  | { status: 'not_due'; remainingSeconds: number }
  | { status: 'skipped'; reason: string };

/** First deliver_now call: what would be delivered, and the token that confirms it. */
export interface DeliverNowConfirmation {
  status: 'confirmation_required';
  postId: Id;
  title: string;
  revisionId: Id;
  revisionNumber: number;
  /** Servers (and accounts) following the blog that would receive the post. */
  destinations: { servers: number; followers: number };
  federationDueAt: Date | null;
  confirmToken: string;
  /** The confirming call is accepted from this time... */
  confirmAfter: Date;
  /** ...until this one. */
  expiresAt: Date;
}

export type AgentDeliverNowResult =
  | DeliverNowConfirmation
  | { status: 'delivered'; post: PostRecord; revision: RevisionRecord };

export interface ApproveResult {
  post: PostRecord;
  approval: ApprovalRecord;
  dispatch: 'queue' | 'immediate' | 'none';
  publish?: PublishOutcome;
}

export class PostService {
  readonly #ctx: ServiceContext;
  readonly #notifications: NotificationService;
  readonly #quotas: AgentQuotaService;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
    this.#notifications = new NotificationService(ctx);
    this.#quotas = new AgentQuotaService(ctx);
  }

  /** Notifications are best effort: a failure must not undo the operation that triggered it. */
  async #notifySafely(run: () => Promise<unknown>): Promise<void> {
    try {
      await run();
    } catch (error) {
      console.error('notification failed', error);
    }
  }

  async createDraft(principal: Principal, input: CreateDraftInput): Promise<PostWithRevision> {
    const { repo } = this.#ctx;
    const blog = await loadBlog(repo, input.blogId);
    await requireBlogCapability(repo, blog, principal, 'write');
    const slug = input.slug ?? generateSlug();
    assertUsableSlug(slug);
    // Every way an agent creates a draft (create_draft, plugin tools such as translate_post,
    // the HTTP API) takes its slot of the daily quota here (design §5.1).
    const quota = await this.#quotas.reserve(principal, 'drafts', {
      blogId: blog.id,
      action: 'post.create_draft',
      targetType: 'post',
    });
    const { post, revision } = await quota.guard(async () => {
      const created = await repo.createPost({
        blogId: blog.id,
        ownerActorId: blog.actorId,
        authorUserId: principal.userId,
        slug,
      });
      const first = await this.#insertRevision(authorOf(principal), created, null, {
        title: input.title,
        bodyMd: input.bodyMd,
        frontmatter: input.frontmatter,
      });
      const updated = await repo.updatePost(created.id, { headRevisionId: first.id });
      if (!updated) throw notFound('post');
      return { post: updated, revision: first };
    });
    await quota.commit({
      targetId: post.id,
      revisionId: revision.id,
      revisionHash: revision.contentHash,
    });
    return { post, revision };
  }

  /** Optimistic lock: baseRevisionId must still be the head. A new head voids approvals. */
  async updateDraft(
    principal: Principal,
    postId: Id,
    input: UpdateDraftInput,
    options: { assistedBy?: string | null } = {},
  ): Promise<PostWithRevision & { created: boolean }> {
    const { repo } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    assertCanWritePost(access, post, principal);
    return this.#appendRevision(post, blog, input, {
      author: authorOf(principal, options.assistedBy),
      principal,
    });
  }

  /**
   * A draft update by a member of a remote org under an edit grant (design §7.2). The
   * caller (DelegationService) has verified the signature and the grant. The slug stays.
   */
  async delegatedUpdateDraft(
    delegate: DelegateActor,
    postId: Id,
    input: Omit<UpdateDraftInput, 'slug'>,
  ): Promise<PostWithRevision & { created: boolean }> {
    const { post, blog } = await this.#loadPost(postId);
    return this.#appendRevision(
      post,
      blog,
      { ...input },
      {
        author: {
          authorKind: 'human',
          authorUserId: null,
          agentClientId: null,
          authorActorUri: delegate.actorUri,
        },
        principal: null,
        delegate,
      },
    );
  }

  async #appendRevision(
    post: PostRecord,
    blog: BlogRecord,
    input: UpdateDraftInput,
    by: { author: RevisionAuthor; principal: Principal | null; delegate?: DelegateActor },
  ): Promise<PostWithRevision & { created: boolean }> {
    const { repo } = this.#ctx;
    const postId = post.id;
    if (post.headRevisionId !== input.baseRevisionId) {
      throw staleBase(post.headRevisionId);
    }
    const head = await this.#requireRevision(post.headRevisionId);
    let current = post;
    if (by.principal && input.slug !== undefined && input.slug !== post.slug) {
      current = await this.#renameSlug(by.principal, post, input.slug, input.baseRevisionId);
    }
    if (
      input.title === undefined &&
      input.bodyMd === undefined &&
      input.frontmatter === undefined
    ) {
      return { post: current, revision: head, created: false };
    }
    const next: DraftContent = {
      title: input.title ?? head.title,
      bodyMd: input.bodyMd ?? head.bodyMd,
      frontmatter: input.frontmatter === undefined ? head.frontmatterJson : input.frontmatter,
    };
    if ((await contentHash(next)) === head.contentHash) {
      return { post: current, revision: head, created: false };
    }

    let revision: RevisionRecord;
    try {
      revision = await this.#insertRevision(by.author, post, head, next);
    } catch (error) {
      if (isDomainError(error) && error.code === 'conflict') {
        const latest = await repo.getPost(postId);
        throw staleBase(latest?.headRevisionId ?? null);
      }
      throw error;
    }
    const updated = await repo.updatePost(
      post.id,
      { headRevisionId: revision.id, status: 'draft', scheduledAt: null },
      { headRevisionId: head.id },
    );
    if (!updated) {
      await repo.deleteRevision(revision.id);
      const latest = await repo.getPost(postId);
      throw staleBase(latest?.headRevisionId ?? null);
    }
    await repo.invalidateApprovals(post.id, this.#ctx.clock.now());
    await audit(this.#ctx, by.principal, {
      blogId: blog.id,
      action: by.delegate ? 'post.delegated_update_draft' : 'post.update_draft',
      targetType: 'post',
      targetId: post.id,
      revisionId: revision.id,
      revisionHash: revision.contentHash,
      ...delegateAudit(by.delegate),
      metadata: {
        ...(post.status !== 'draft' && { previousStatus: post.status }),
        ...(by.delegate && { orgActorUri: by.delegate.orgActorUri, baseRevisionId: head.id }),
      },
    });
    if (by.delegate) {
      const delegate = by.delegate;
      await this.#notifySafely(async () => {
        await this.#notifications.notify({
          userIds: await this.#stakeholders(post, blog),
          kind: 'delegated_edit',
          blogId: blog.id,
          subjectType: 'post',
          subjectId: post.id,
          data: {
            title: revision.title,
            revisionId: revision.id,
            revisionNumber: revision.number,
            actorUri: delegate.actorUri,
            orgActorUri: delegate.orgActorUri,
          },
        });
      });
    }
    return { post: updated, revision, created: true };
  }

  /** The post's author and everyone who may approve in its blog. */
  async #stakeholders(post: PostRecord, blog: BlogRecord): Promise<Id[]> {
    const approvers = await approversOf(this.#ctx.repo, blog);
    return post.authorUserId ? [post.authorUserId, ...approvers] : approvers;
  }

  /** The head of a post for a verified delegate (no draft-access check: the grant is the access). */
  async delegatedGet(postId: Id): Promise<PostWithRevision> {
    const { post } = await this.#loadPost(postId);
    return { post, revision: await this.#requireRevision(post.headRevisionId) };
  }

  /** head requires draft access; published is public. */
  async getPost(
    principal: Principal | null,
    postId: Id,
    version: 'head' | 'published' = 'head',
  ): Promise<PostWithRevision> {
    const { repo } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    if (version === 'published') {
      if (!post.publishedRevisionId) throw notFound('published revision');
      return { post, revision: await this.#requireRevision(post.publishedRevisionId) };
    }
    const access = await getBlogAccess(repo, blog, principal?.userId ?? null);
    if (!access.capabilities.has('read_drafts')) throw notFound('post');
    return { post, revision: await this.#requireRevision(post.headRevisionId) };
  }

  async listPosts(
    principal: Principal | null,
    blogId: Id,
    options: { visibility?: PostVisibility; limit?: number; offset?: number } = {},
  ): Promise<PostSummary[]> {
    const { repo } = this.#ctx;
    const blog = await loadBlog(repo, blogId);
    const visibility = options.visibility ?? 'published';
    if (visibility !== 'published') {
      const access = await getBlogAccess(repo, blog, principal?.userId ?? null);
      if (!access.capabilities.has('read_drafts')) {
        throw new DomainError('forbidden', 'draft access required');
      }
    }
    const posts = await repo.listPosts({
      blogId,
      visibility,
      limit: Math.min(options.limit ?? 20, 100),
      offset: options.offset ?? 0,
    });
    const revisionIds = posts.flatMap((p) => {
      const id = visibility === 'published' ? p.publishedRevisionId : p.headRevisionId;
      return id ? [id] : [];
    });
    const byId = new Map((await repo.getRevisions(revisionIds)).map((r) => [r.id, r]));
    return posts.map((post) => {
      const rev = byId.get(
        (visibility === 'published' ? post.publishedRevisionId : post.headRevisionId) ?? '',
      );
      return { post, title: rev?.title ?? '', excerpt: rev?.excerpt ?? null };
    });
  }

  async requestReview(
    principal: Principal,
    postId: Id,
    input: { revisionId: Id; note?: string | null } & ChangeMeta,
  ): Promise<PostRecord> {
    const { repo } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    assertCanWritePost(access, post, principal);
    return this.#submitForReview(post, blog, input, { principal });
  }

  /** Review request by a member of a remote org under an edit grant. */
  async delegatedRequestReview(
    delegate: DelegateActor,
    postId: Id,
    input: { revisionId: Id; note?: string | null } & ChangeMeta,
  ): Promise<PostRecord> {
    const { post, blog } = await this.#loadPost(postId);
    return this.#submitForReview(post, blog, input, { principal: null, delegate });
  }

  async #submitForReview(
    post: PostRecord,
    blog: BlogRecord,
    input: { revisionId: Id; note?: string | null } & ChangeMeta,
    by: { principal: Principal | null; delegate?: DelegateActor },
  ): Promise<PostRecord> {
    const { repo } = this.#ctx;
    const { principal, delegate } = by;
    if (post.headRevisionId !== input.revisionId) throw staleBase(post.headRevisionId);
    if (post.status !== 'draft') {
      throw new DomainError('invalid_state', `cannot request review from ${post.status}`);
    }
    if (post.publishedRevisionId === input.revisionId) {
      throw new DomainError('invalid_state', 'revision is already published');
    }
    // An agent's review request takes its slot of the daily quota (design §5.1).
    const quota = await this.#quotas.reserve(principal, 'reviews', {
      blogId: blog.id,
      action: delegate ? 'post.delegated_request_review' : 'post.request_review',
      targetType: 'post',
      targetId: post.id,
      revisionId: input.revisionId,
      ...delegateAudit(delegate),
    });
    const { revision, updated } = await quota.guard(async () => {
      const applied = await this.#applyChangeMeta(input.revisionId, input);
      const moved = await repo.updatePost(
        post.id,
        { status: 'awaiting_approval' },
        { headRevisionId: input.revisionId, status: ['draft'] },
      );
      if (!moved) throw new DomainError('conflict', 'post changed concurrently');
      return { revision: applied, updated: moved };
    });
    await quota.commit({
      revisionId: revision.id,
      revisionHash: revision.contentHash,
      metadata:
        input.note || delegate
          ? {
              ...(input.note && { note: input.note }),
              ...(delegate && { orgActorUri: delegate.orgActorUri }),
            }
          : null,
    });
    await this.#notifySafely(async () => {
      const reviewers = await approversOf(repo, blog);
      await this.#notifications.notify({
        userIds: reviewers,
        kind: 'review_requested',
        actorUserId: principal?.userId ?? null,
        // An agent asking on behalf of its user should still reach that user.
        includeActor: principal?.via === 'agent',
        blogId: blog.id,
        subjectType: 'post',
        subjectId: post.id,
        data: {
          title: revision.title,
          revisionId: revision.id,
          note: input.note ?? null,
          agentClientId: principal ? agentClientIdOf(principal) : null,
          ...(delegate && { actorUri: delegate.actorUri, orgActorUri: delegate.orgActorUri }),
        },
      });
    });
    return updated;
  }

  /**
   * Publish by a member of a remote org whose grant includes `publish`: the author approved
   * in advance by granting it, so the approval is recorded in the granting user's name. Like
   * agent publishing it is never immediate: the post is scheduled after the grace period.
   */
  async delegatedPublish(
    delegate: DelegateActor,
    postId: Id,
    input: { revisionId: Id } & ChangeMeta,
  ): Promise<ApproveResult> {
    const { repo, clock } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    if (!delegate.grantedByUserId) {
      throw new DomainError('forbidden', 'the user who granted publishing no longer exists', {
        reason: 'grantor_missing',
      });
    }
    // The approval is recorded in the grantor's name, so it needs what a human approval needs.
    await requireVerifiedEmail(this.#ctx, delegate.grantedByUserId, 'publishing');
    // The approval is recorded in the grantor's name: they must still be able to give it.
    const grantor = await repo.getUser(delegate.grantedByUserId);
    const access = await getBlogAccess(repo, blog, delegate.grantedByUserId);
    if (grantor?.status !== 'active' || !access.capabilities.has('approve')) {
      throw new DomainError('forbidden', 'the user who granted publishing can no longer approve', {
        reason: 'grantor_lacks_permission',
      });
    }
    if (post.headRevisionId !== input.revisionId) throw staleBase(post.headRevisionId);
    if (post.status !== 'draft' && post.status !== 'awaiting_approval') {
      throw new DomainError('invalid_state', `cannot publish from ${post.status}`);
    }
    if (post.publishedRevisionId === input.revisionId) {
      throw new DomainError('invalid_state', 'revision is already published');
    }
    const settings = await repo.getInstanceSettings();
    const now = clock.now();
    const scheduledAt = new Date(now.getTime() + settings.publishGraceMinutes * 60_000);
    const revision = await this.#applyChangeMeta(input.revisionId, input);
    const approval = await repo.insertApproval({
      blogId: blog.id,
      revisionId: revision.id,
      approvedBy: delegate.grantedByUserId,
    });
    // Like agent publishing: the site publish waited, so delivery goes out with it.
    const updated = await repo.updatePost(
      post.id,
      {
        status: 'scheduled',
        scheduledAt,
        ...(post.federationState === null && { federationDueAt: scheduledAt }),
      },
      { headRevisionId: revision.id, status: ['draft', 'awaiting_approval'] },
    );
    if (!updated) {
      await repo.invalidateApprovals(post.id, now);
      throw new DomainError('conflict', 'post changed concurrently', { reason: 'approval_stale' });
    }
    await audit(this.#ctx, null, {
      blogId: blog.id,
      action: 'post.delegated_publish',
      targetType: 'post',
      targetId: post.id,
      revisionId: revision.id,
      revisionHash: revision.contentHash,
      ...delegateAudit(delegate),
      metadata: {
        orgActorUri: delegate.orgActorUri,
        scheduledAt: scheduledAt.toISOString(),
        approvalId: approval.id,
      },
    });
    return { approval, ...(await this.#dispatchPublish(updated, revision.id, scheduledAt, now)) };
  }

  /**
   * Human approval of a specific revision (web session only). The site shows the revision right
   * away (or at `publishAt`); delivery to other servers and RSS waits for the instance grace
   * period after that (design §4). The approval is void as soon as the head moves.
   */
  async approve(
    principal: Principal,
    postId: Id,
    input: { revisionId: Id; publishAt?: Date | null } & ChangeMeta,
  ): Promise<ApproveResult> {
    requireSessionPrincipal(principal, 'approve');
    const { repo, clock } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    await requireBlogCapability(repo, blog, principal, 'approve');
    await requireVerifiedEmail(this.#ctx, principal.userId, 'approving posts');
    if (post.status !== 'awaiting_approval') {
      throw new DomainError('invalid_state', `cannot approve from ${post.status}`);
    }
    if (post.headRevisionId !== input.revisionId) {
      throw new DomainError('conflict', 'revision is no longer the head', {
        reason: 'approval_stale',
        headRevisionId: post.headRevisionId,
      });
    }
    const settings = await repo.getInstanceSettings();
    const now = clock.now();
    // Local-development shortcut (PUBLISH_MODE=immediate): no waiting at all.
    const immediateMode = this.#ctx.config.publishMode === 'immediate';
    const scheduledAt =
      !immediateMode && input.publishAt && input.publishAt.getTime() > now.getTime()
        ? input.publishAt
        : now;
    const federationDueAt = new Date(
      scheduledAt.getTime() + (immediateMode ? 0 : settings.publishGraceMinutes * 60_000),
    );

    const revision = await this.#applyChangeMeta(input.revisionId, input);
    const approval = await repo.insertApproval({
      blogId: blog.id,
      revisionId: revision.id,
      approvedBy: principal.userId,
    });
    // A post still waiting for (or held from) its first delivery keeps that delivery's time.
    const updated = await repo.updatePost(
      post.id,
      {
        status: 'scheduled',
        scheduledAt,
        ...(post.federationState === null && { federationDueAt }),
      },
      { headRevisionId: revision.id, status: ['awaiting_approval'] },
    );
    if (!updated) {
      await repo.invalidateApprovals(post.id, now);
      throw new DomainError('conflict', 'post changed concurrently', { reason: 'approval_stale' });
    }
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'post.approve',
      targetType: 'post',
      targetId: post.id,
      revisionId: revision.id,
      revisionHash: revision.contentHash,
      metadata: {
        scheduledAt: scheduledAt.toISOString(),
        ...(post.federationState === null && { federationDueAt: federationDueAt.toISOString() }),
      },
    });

    return { approval, ...(await this.#dispatchPublish(updated, revision.id, scheduledAt, now)) };
  }

  /**
   * Agent publishing under the blog's auto-publish policy (design §5). Delivery to other servers
   * always waits for the grace period (max of the policy and the instance). The site publish
   * waits too (`after_grace`, the default; delivery then goes out with it) unless the blog set
   * `agentSitePublish: 'immediate'`.
   */
  async agentPublish(
    principal: Principal,
    postId: Id,
    input: { revisionId: Id } & ChangeMeta,
  ): Promise<ApproveResult> {
    if (principal.via !== 'agent') {
      throw new DomainError('forbidden', 'use approve from the web UI', {
        reason: 'agent_only',
      });
    }
    const { repo, clock } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    assertCanWritePost(access, post, principal);
    if (!access.capabilities.has('approve')) {
      throw new DomainError('forbidden', 'the authorizing user cannot approve in this blog', {
        reason: 'approve_capability_required',
      });
    }
    // Publishing on the user's behalf needs what their own approval needs.
    await requireVerifiedEmail(this.#ctx, principal.userId, 'publishing');
    if (post.headRevisionId !== input.revisionId) throw staleBase(post.headRevisionId);
    if (post.status !== 'draft' && post.status !== 'awaiting_approval') {
      throw new DomainError('invalid_state', `cannot publish from ${post.status}`);
    }
    if (post.publishedRevisionId === input.revisionId) {
      throw new DomainError('invalid_state', 'revision is already published');
    }
    const head = await this.#requireRevision(input.revisionId);
    const policy = await this.#agentPolicy(blog.id);
    const now = clock.now();
    const publishedInLast24h = await repo.countAudit({
      blogId: blog.id,
      action: AGENT_QUOTA_ACTIONS,
      since: new Date(now.getTime() - 24 * 60 * 60 * 1000),
      agentOnly: true,
    });
    const decision = evaluateAgentPolicy(policy, {
      clientId: principal.agentClientId,
      topics: topicsOf(head.frontmatterJson),
      publishedInLast24h,
    });
    if (!decision.allowed) {
      if (decision.rule === 'daily_limit') {
        throw await this.#dailyLimitReached(blog.id, policy.dailyLimit, publishedInLast24h);
      }
      throw new DomainError('forbidden', decision.message, {
        reason: 'agent_policy',
        rule: decision.rule,
      });
    }

    const settings = await repo.getInstanceSettings();
    const graceMinutes = Math.max(policy.graceMinutes, settings.publishGraceMinutes);
    const federationDueAt = new Date(now.getTime() + graceMinutes * 60_000);
    const scheduledAt = policy.agentSitePublish === 'immediate' ? now : federationDueAt;
    // The count above is only a fast path; the reservation is the authoritative quota check, of
    // the blog's agent policy limit and the user's daily publishes (all their agents together).
    const quota = await this.#quotas.reserve(
      principal,
      'publishes',
      {
        blogId: blog.id,
        action: AGENT_PUBLISH_ACTION,
        targetType: 'post',
        targetId: post.id,
        revisionId: head.id,
        revisionHash: head.contentHash,
        metadata: {
          scheduledAt: scheduledAt.toISOString(),
          federationDueAt: federationDueAt.toISOString(),
          agentSitePublish: policy.agentSitePublish,
          graceMinutes,
        },
      },
      { blogMax: policy.dailyLimit, blogExtra: { reason: 'agent_policy', rule: 'daily_limit' } },
    );
    const result = await quota.guard(async () => {
      const revision = await this.#applyChangeMeta(head.id, input);
      const approval = await repo.insertApproval({
        blogId: blog.id,
        revisionId: revision.id,
        approvedBy: principal.userId,
        agentClientId: principal.agentClientId,
      });
      const updated = await repo.updatePost(
        post.id,
        {
          status: 'scheduled',
          scheduledAt,
          ...(post.federationState === null && { federationDueAt }),
        },
        { headRevisionId: revision.id, status: ['draft', 'awaiting_approval'] },
      );
      if (!updated) {
        await repo.invalidateApprovals(post.id, now);
        throw new DomainError('conflict', 'post changed concurrently', {
          reason: 'approval_stale',
        });
      }
      return {
        approval,
        ...(await this.#dispatchPublish(updated, revision.id, scheduledAt, now)),
      };
    });
    await quota.commit();
    return result;
  }

  /** The blog's agent policy; its daily limit never exceeds the instance's per-user limit. */
  async #agentPolicy(blogId: Id): Promise<Omit<AgentPolicyRecord, 'blogId' | 'updatedAt'>> {
    const [stored, settings] = await Promise.all([
      this.#ctx.repo.getAgentPolicy(blogId),
      this.#ctx.repo.getInstanceSettings(),
    ]);
    const policy = { ...DEFAULT_AGENT_POLICY, ...stored };
    return { ...policy, dailyLimit: Math.min(policy.dailyLimit, settings.agentDailyPublishes) };
  }

  /** The blog's daily limit of agent publishes / deliveries is used up. */
  async #dailyLimitReached(blogId: Id, limit: number, used: number): Promise<RateLimitError> {
    const now = this.#ctx.clock.now().getTime();
    const rows = await this.#ctx.repo.agentUsage({
      blogId,
      actions: AGENT_QUOTA_ACTIONS,
      since: new Date(now - AGENT_QUOTA_WINDOW_MS),
    });
    const oldest = Math.min(...rows.map((r) => r.oldest.getTime()));
    return new RateLimitError(
      {
        limit: 'daily',
        kind: 'publishes',
        scope: 'blog',
        blog_id: blogId,
        max: limit,
        used,
        window_seconds: AGENT_QUOTA_WINDOW_MS / 1000,
        retry_after:
          limit === 0
            ? null
            : Number.isFinite(oldest)
              ? Math.max(1, Math.ceil((oldest + AGENT_QUOTA_WINDOW_MS - now) / 1000))
              : AGENT_QUOTA_WINDOW_MS / 1000,
      },
      { reason: 'agent_policy', rule: 'daily_limit' },
    );
  }

  /** Publishes inline when the site publish is due now (no queue); otherwise sends the delayed job. */
  async #dispatchPublish(
    post: PostRecord,
    revisionId: Id,
    scheduledAt: Date,
    now: Date,
  ): Promise<Omit<ApproveResult, 'approval'>> {
    const job = { type: 'post.publish' as const, postId: post.id, revisionId };
    if (scheduledAt.getTime() <= now.getTime()) {
      const publish = await this.executePublish(job, { ignoreSchedule: true });
      // A post:beforePublish gate said "not yet": the post stays scheduled and the queue retries.
      if (publish.status === 'blocked' && this.#ctx.jobs) {
        await this.#ctx.jobs.send(job, { delaySeconds: GATE_RETRY_SECONDS });
      }
      const latest = (await this.#ctx.repo.getPost(post.id)) ?? post;
      return { post: latest, dispatch: 'immediate', publish };
    }
    if (this.#ctx.jobs) {
      const delaySeconds = Math.max(0, Math.ceil((scheduledAt.getTime() - now.getTime()) / 1000));
      await this.#ctx.jobs.send(job, {
        delaySeconds: Math.min(delaySeconds, MAX_QUEUE_DELAY_SECONDS),
      });
      return { post, dispatch: 'queue' };
    }
    return { post, dispatch: 'none' };
  }

  /** Withdraws a review request or cancels a scheduled publish (back to draft). */
  async cancelSchedule(principal: Principal, postId: Id): Promise<PostRecord> {
    const { repo, clock } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    assertCanWritePost(access, post, principal);
    if (post.status !== 'scheduled' && post.status !== 'awaiting_approval') {
      throw new DomainError('invalid_state', `nothing to cancel in ${post.status}`);
    }
    const updated = await repo.updatePost(
      post.id,
      {
        status: 'draft',
        scheduledAt: null,
        // The planned delivery of a never-published post goes with the schedule.
        ...(post.federationState === null && { federationDueAt: null }),
      },
      { status: ['scheduled', 'awaiting_approval'] },
    );
    if (!updated) throw new DomainError('conflict', 'post changed concurrently');
    await repo.invalidateApprovals(post.id, clock.now());
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'post.cancel_schedule',
      targetType: 'post',
      targetId: post.id,
      metadata: { previousStatus: post.status },
    });
    return updated;
  }

  /**
   * "今すぐ配信" (web session and approve capability; never an agent token or MCP). Skips what is
   * left of the wait: a scheduled revision is published on the site now (needs a valid approval;
   * a post that was never published is delivered with it), and a post whose delivery is pending
   * or was withheld goes out to other servers and RSS now. Delayed jobs that arrive later find
   * nothing left to do.
   */
  async deliverNow(principal: Principal, postId: Id): Promise<PostWithRevision> {
    requireSessionPrincipal(principal, 'deliver now');
    const { repo, clock } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    await requireBlogCapability(repo, blog, principal, 'approve');
    const awaitingDelivery =
      post.publishedRevisionId !== null &&
      (post.federationState === 'pending' || post.federationState === 'withheld');
    if (post.status !== 'scheduled' && !awaitingDelivery) {
      throw new DomainError('invalid_state', 'there is nothing waiting to be delivered', {
        reason: post.federationState === 'delivered' ? 'already_delivered' : 'not_published',
      });
    }
    const metadata: Record<string, unknown> = {
      ...(post.federationDueAt && { federationDueAt: post.federationDueAt.toISOString() }),
      ...(post.federationState === 'withheld' && { resumed: true }),
    };

    if (post.status === 'scheduled') {
      const revisionId = post.headRevisionId;
      const approval = revisionId ? await repo.findActiveApproval(revisionId) : null;
      if (!revisionId || !approval) {
        throw new DomainError('conflict', 'the approval is no longer valid', {
          reason: 'approval_stale',
          headRevisionId: revisionId,
        });
      }
      if (post.federationState === null) {
        // A first publish goes out to other servers right away too.
        await repo.updatePost(
          post.id,
          { federationDueAt: clock.now() },
          { status: ['scheduled'], federationState: [null] },
        );
      }
      const outcome = await this.executePublish(
        { postId: post.id, revisionId },
        { ignoreSchedule: true },
      );
      if (outcome.status === 'blocked') {
        throw new DomainError('invalid_state', `publishing was blocked: ${outcome.reason}`, {
          reason: 'publish_blocked',
          gateReason: outcome.reason,
        });
      }
      if (outcome.status !== 'published') {
        throw new DomainError('conflict', 'post changed concurrently', {
          reason: outcome.status === 'skipped' ? outcome.reason : outcome.status,
        });
      }
      Object.assign(metadata, {
        approvalId: approval.id,
        scheduledAt: post.scheduledAt?.toISOString() ?? null,
        ...(approval.agentClientId && { scheduledByAgent: approval.agentClientId }),
      });
    }

    const current = await repo.getPost(post.id);
    if (current?.federationState === 'withheld') {
      await repo.updatePost(
        post.id,
        { federationState: 'pending' },
        { federationState: ['withheld'] },
      );
    }
    if (current?.federationState === 'pending' || current?.federationState === 'withheld') {
      const delivered = await this.executeFederate({ postId: post.id }, { force: true });
      if (delivered.status !== 'delivered') {
        throw new DomainError('conflict', 'post changed concurrently', {
          reason: delivered.status === 'skipped' ? delivered.reason : delivered.status,
        });
      }
    }

    const latest = await repo.getPost(post.id);
    if (!latest?.publishedRevisionId) throw notFound('post');
    const revision = await this.#requireRevision(latest.publishedRevisionId);
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'post.deliver_now',
      targetType: 'post',
      targetId: post.id,
      revisionId: revision.id,
      revisionHash: revision.contentHash,
      metadata,
    });
    return { post: latest, revision };
  }

  /**
   * "配信を取り消す": keeps a published post on the site but holds back its pending delivery to
   * other servers and RSS. `deliverNow` resumes it.
   */
  async withholdDelivery(principal: Principal, postId: Id): Promise<PostRecord> {
    requireSessionPrincipal(principal, 'withhold delivery');
    const { repo } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    await requireBlogCapability(repo, blog, principal, 'approve');
    if (post.federationState !== 'pending') {
      throw new DomainError('invalid_state', 'no delivery is pending', {
        reason:
          post.federationState === 'delivered'
            ? 'already_delivered'
            : post.federationState === 'withheld'
              ? 'already_withheld'
              : 'not_published',
      });
    }
    const updated = await repo.updatePost(
      post.id,
      { federationState: 'withheld' },
      { federationState: ['pending'] },
    );
    if (!updated) throw new DomainError('conflict', 'post changed concurrently');
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'post.withhold_delivery',
      targetType: 'post',
      targetId: post.id,
      revisionId: post.publishedRevisionId,
      metadata: { federationDueAt: post.federationDueAt?.toISOString() ?? null },
    });
    return updated;
  }

  /**
   * Queue consumer of `post.federate`: once the grace period is over, marks the post delivered
   * and fires `post:federate` with the published revision of that moment, so edits made during
   * the grace period go out as one Create. Safe to run more than once.
   */
  async executeFederate(
    job: { postId: Id },
    options: { force?: boolean } = {},
  ): Promise<FederateOutcome> {
    const { repo, clock, hooks } = this.#ctx;
    const post = await repo.getPost(job.postId);
    if (!post || post.deletedAt) return { status: 'skipped', reason: 'post_missing' };
    if (!post.publishedRevisionId) return { status: 'skipped', reason: 'not_published' };
    if (post.federationState !== 'pending') {
      return {
        status: 'skipped',
        reason: post.federationState === 'withheld' ? 'withheld' : 'not_pending',
      };
    }
    const now = clock.now();
    if (!options.force && post.federationDueAt && post.federationDueAt.getTime() > now.getTime()) {
      return {
        status: 'not_due',
        remainingSeconds: Math.ceil((post.federationDueAt.getTime() - now.getTime()) / 1000),
      };
    }
    const updated = await repo.updatePost(
      post.id,
      { federationState: 'delivered' },
      { federationState: ['pending'] },
    );
    if (!updated?.publishedRevisionId) return { status: 'skipped', reason: 'concurrent_change' };
    const revision = await this.#requireRevision(updated.publishedRevisionId);
    await audit(this.#ctx, null, {
      blogId: post.blogId,
      action: 'post.federate',
      targetType: 'post',
      targetId: post.id,
      revisionId: revision.id,
      revisionHash: revision.contentHash,
      metadata: {
        dueAt: post.federationDueAt?.toISOString() ?? null,
        ...(options.force && { early: true }),
      },
    });
    await hooks.emit('post:federate', { post: updated, revision });
    return { status: 'delivered', post: updated, revision };
  }

  /**
   * MCP `deliver_now` (design §5): an agent expedites the pending delivery of a published post.
   * Two calls: the first returns what would be delivered and a one-time confirm token; the
   * second, 30 s to 10 min later, delivers. Needs the posts:expedite scope (checked by the MCP
   * layer), the instance and blog switches, an enabled agent policy and its daily quota (shared
   * with agent publishes). Never publishes on the site: a post not yet published is refused.
   */
  async agentDeliverNow(
    principal: Principal,
    postId: Id,
    input: { confirmToken?: string | null } = {},
  ): Promise<AgentDeliverNowResult> {
    if (principal.via !== 'agent') {
      throw new DomainError('forbidden', 'use 今すぐ配信 in the web UI', { reason: 'agent_only' });
    }
    const { repo, clock, kv } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('approve')) {
      throw new DomainError('forbidden', 'the authorizing user cannot approve in this blog', {
        reason: 'approve_capability_required',
      });
    }
    const settings = await repo.getInstanceSettings();
    const policy = await this.#agentPolicy(blog.id);
    if (!settings.allowAgentExpedite || !policy.allowAgentExpedite) {
      throw new DomainError('forbidden', 'agents may not expedite delivery here', {
        reason: 'expedite_disabled',
        instance: settings.allowAgentExpedite,
        blog: policy.allowAgentExpedite,
      });
    }
    if (!policy.autoPublishEnabled) {
      throw new DomainError('forbidden', 'auto publishing by agents is disabled', {
        reason: 'agent_policy',
        rule: 'disabled',
      });
    }
    if (policy.allowedClientIds && !policy.allowedClientIds.includes(principal.agentClientId)) {
      throw new DomainError('forbidden', 'this agent is not allowed to publish', {
        reason: 'agent_policy',
        rule: 'client',
      });
    }
    if (!kv) {
      throw new DomainError('invalid_state', 'deliver_now is not available on this instance', {
        reason: 'unavailable',
      });
    }
    const now = clock.now();
    const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    // The confirming call: the token is checked first so a reused or late token says so.
    let ticket: DeliverNowTicket | null = null;
    let key: string | null = null;
    if (input.confirmToken) {
      key = await ticketKey(input.confirmToken);
      ticket = parseTicket(await kv.get(key));
      const refuse = (reason: string, message: string, extra: Record<string, unknown> = {}) =>
        new DomainError('invalid_state', message, { reason, ...extra });
      if (
        !ticket ||
        ticket.postId !== post.id ||
        ticket.clientId !== principal.agentClientId ||
        ticket.userId !== principal.userId
      ) {
        throw refuse('expired', 'the confirm token is unknown or expired; call deliver_now again');
      }
      if (ticket.usedAt !== null) throw refuse('used', 'the confirm token was already used');
      const elapsed = (now.getTime() - ticket.issuedAt) / 1000;
      if (elapsed < DELIVER_NOW_MIN_WAIT_SECONDS) {
        throw refuse('too_soon', 'confirm at least 30 seconds after the first call', {
          retryAfterSeconds: Math.ceil(DELIVER_NOW_MIN_WAIT_SECONDS - elapsed),
        });
      }
      if (elapsed > DELIVER_NOW_TTL_SECONDS) {
        throw refuse('expired', 'the confirm token expired (10 minutes); call deliver_now again');
      }
    }

    if (!post.publishedRevisionId) {
      throw new DomainError('invalid_state', 'the post is not published on the site yet', {
        reason: 'not_published',
      });
    }
    if (post.federationState !== 'pending') {
      throw new DomainError(
        post.federationState === 'withheld' ? 'forbidden' : 'invalid_state',
        post.federationState === 'withheld'
          ? 'a human withheld the delivery of this post'
          : 'no delivery is pending',
        {
          reason:
            post.federationState === 'delivered'
              ? 'already_delivered'
              : post.federationState === 'withheld'
                ? 'withheld'
                : 'not_pending',
        },
      );
    }
    const revision = await this.#requireRevision(post.publishedRevisionId);
    const usedToday = await repo.countAudit({
      blogId: blog.id,
      action: AGENT_QUOTA_ACTIONS,
      since,
      agentOnly: true,
    });
    if (usedToday >= policy.dailyLimit) {
      throw await this.#dailyLimitReached(blog.id, policy.dailyLimit, usedToday);
    }

    if (!ticket || !key) {
      const token = randomToken();
      const issued: DeliverNowTicket = {
        postId: post.id,
        revisionId: revision.id,
        clientId: principal.agentClientId,
        userId: principal.userId,
        issuedAt: now.getTime(),
        usedAt: null,
      };
      // Kept past its validity so a late or repeated confirmation gets a precise reason.
      await kv.put(await ticketKey(token), JSON.stringify(issued), { expirationTtl: 60 * 60 });
      return {
        status: 'confirmation_required',
        postId: post.id,
        title: revision.title,
        revisionId: revision.id,
        revisionNumber: revision.number,
        destinations: await this.#destinations(post.ownerActorId),
        federationDueAt: post.federationDueAt,
        confirmToken: token,
        confirmAfter: new Date(now.getTime() + DELIVER_NOW_MIN_WAIT_SECONDS * 1000),
        expiresAt: new Date(now.getTime() + DELIVER_NOW_TTL_SECONDS * 1000),
      };
    }

    if (ticket.revisionId !== revision.id) {
      throw new DomainError(
        'invalid_state',
        'the published revision changed; call deliver_now again',
        { reason: 'revision_changed', revisionId: revision.id },
      );
    }

    const quota = await this.#quotas.reserve(
      principal,
      'publishes',
      {
        blogId: blog.id,
        action: AGENT_DELIVER_NOW_ACTION,
        targetType: 'post',
        targetId: post.id,
        revisionId: revision.id,
        revisionHash: revision.contentHash,
        metadata: { federationDueAt: post.federationDueAt?.toISOString() ?? null },
      },
      { blogMax: policy.dailyLimit, blogExtra: { reason: 'agent_policy', rule: 'daily_limit' } },
    );
    const delivered = await quota.guard(async () => {
      // One-time: spent before delivering (a concurrent second use still delivers nothing, since
      // the pending -> delivered switch is guarded).
      await kv.put(key, JSON.stringify({ ...ticket, usedAt: now.getTime() }), {
        expirationTtl: 60 * 60,
      });
      const outcome = await this.executeFederate({ postId: post.id }, { force: true });
      if (outcome.status !== 'delivered') {
        throw new DomainError('conflict', 'the post changed concurrently', {
          reason: outcome.status === 'skipped' ? outcome.reason : outcome.status,
        });
      }
      return outcome;
    });
    await quota.commit();
    await this.#notifySafely(async () => {
      await this.#notifications.notify({
        userIds: await approversOf(repo, blog),
        kind: 'post_delivered_by_agent',
        actorUserId: principal.userId,
        includeActor: true,
        blogId: blog.id,
        subjectType: 'post',
        subjectId: post.id,
        data: {
          title: revision.title,
          revisionNumber: revision.number,
          agentClientId: principal.agentClientId,
        },
      });
    });
    return { status: 'delivered', post: delivered.post, revision: delivered.revision };
  }

  /** Servers (distinct hosts) and accounts following the actor that would get a delivery. */
  async #destinations(actorId: Id): Promise<{ servers: number; followers: number }> {
    const federation = this.#ctx.federation;
    if (!federation) return { servers: 0, followers: 0 };
    try {
      const followers = (await federation.listFollowers(actorId, { limit: 1000 })).filter(
        (f) => f.status === 'accepted',
      );
      return {
        servers: new Set(followers.map((f) => f.actor.host)).size,
        followers: followers.length,
      };
    } catch (error) {
      console.error('listing followers failed', error);
      return { servers: 0, followers: 0 };
    }
  }

  /** Queue consumer entry point. Re-checks every precondition; safe to run more than once. */
  async executePublish(
    job: { postId: Id; revisionId: Id },
    options: { ignoreSchedule?: boolean } = {},
  ): Promise<PublishOutcome> {
    const { repo, clock, renderer, hooks } = this.#ctx;
    const post = await repo.getPost(job.postId);
    if (!post || post.deletedAt) return { status: 'skipped', reason: 'post_missing' };
    if (post.status !== 'scheduled') return { status: 'skipped', reason: 'not_scheduled' };
    if (post.headRevisionId !== job.revisionId)
      return { status: 'skipped', reason: 'head_changed' };
    const approval = await repo.findActiveApproval(job.revisionId);
    // An approval whose approver deleted the account no longer counts (design §3.1).
    const approvedBy = approval?.approvedBy;
    if (!approval || !approvedBy) return { status: 'skipped', reason: 'approval_missing' };
    const now = clock.now();
    if (!options.ignoreSchedule && post.scheduledAt && post.scheduledAt.getTime() > now.getTime()) {
      return {
        status: 'not_due',
        remainingSeconds: Math.ceil((post.scheduledAt.getTime() - now.getTime()) / 1000),
      };
    }

    const current = await this.#requireRevision(job.revisionId);
    const gate = await hooks.check('post:beforePublish', { post, revision: current });
    if (!gate.allowed) return { status: 'blocked', reason: gate.reason };
    const rendered = await renderer.render(current.bodyMd);
    const revision = await repo.updateRevision(current.id, {
      html: rendered.html,
      excerpt: rendered.excerpt,
      // What site search indexes: only text the public page shows (design §4.3).
      searchText: htmlToSearchText(rendered.html),
      publishedAt: current.publishedAt ?? now,
    });
    const previousRevisionId = post.publishedRevisionId;
    // A first publish starts the wait for delivery to other servers and RSS (design §4). While
    // that wait (or a withheld delivery) lasts, new revisions only change the site.
    const firstPublish = post.federationState === null;
    const federationDueAt =
      post.federationDueAt && post.federationDueAt.getTime() > now.getTime()
        ? post.federationDueAt
        : now;
    const updated = await repo.updatePost(
      post.id,
      {
        status: 'published',
        publishedRevisionId: revision.id,
        publishedAt: post.publishedAt ?? now,
        scheduledAt: null,
        ...(firstPublish && { federationState: 'pending' as const, federationDueAt }),
      },
      { headRevisionId: revision.id, status: ['scheduled'] },
    );
    if (!updated) return { status: 'skipped', reason: 'concurrent_change' };

    await audit(
      this.#ctx,
      approval.agentClientId ? agentPrincipal(approvedBy, approval.agentClientId) : null,
      {
        blogId: post.blogId,
        actorUserId: approvedBy,
        action: 'post.publish',
        targetType: 'post',
        targetId: post.id,
        revisionId: revision.id,
        revisionHash: revision.contentHash,
        metadata: { approvalId: approval.id, previousRevisionId },
      },
    );
    await this.#notifySafely(() =>
      this.#notifications
        .notify({
          userIds: [post.authorUserId, approvedBy].filter((id): id is Id => !!id),
          kind: 'post_published',
          blogId: post.blogId,
          subjectType: 'post',
          subjectId: post.id,
          data: { title: revision.title, slug: updated.slug, revisionNumber: revision.number },
        })
        .then(() => undefined),
    );
    if (previousRevisionId && previousRevisionId !== revision.id) {
      await hooks.emit('post:afterUpdate', { post: updated, revision, previousRevisionId });
    } else {
      await hooks.emit('post:afterPublish', { post: updated, revision });
    }
    if (firstPublish) {
      if (federationDueAt.getTime() <= now.getTime()) {
        const delivered = await this.executeFederate({ postId: post.id }, { force: true });
        if (delivered.status === 'delivered') {
          return { status: 'published', post: delivered.post, revision };
        }
      } else if (this.#ctx.jobs) {
        const delaySeconds = Math.ceil((federationDueAt.getTime() - now.getTime()) / 1000);
        await this.#ctx.jobs.send(
          { type: 'post.federate', postId: post.id },
          { delaySeconds: Math.min(delaySeconds, MAX_QUEUE_DELAY_SECONDS) },
        );
      }
    }
    return { status: 'published', post: updated, revision };
  }

  async unpublish(principal: Principal, postId: Id): Promise<PostRecord> {
    const { post, blog } = await this.#loadPost(postId);
    await requireBlogCapability(this.#ctx.repo, blog, principal, 'approve');
    return this.#unpublish(principal, post, blog, 'post.unpublish');
  }

  /**
   * An instance admin takes a reported post off the site (design §7.6). Same effect as the
   * blog's own unpublish (back to a draft, Delete only when it was delivered); the blog's
   * approvers are told.
   */
  async unpublishAsAdmin(
    principal: Principal,
    postId: Id,
    meta: { reportId?: Id } = {},
  ): Promise<PostRecord> {
    requireSessionPrincipal(principal, 'unpublishing posts as an admin');
    await requireInstanceAdmin(this.#ctx.repo, principal);
    const { post, blog } = await this.#loadPost(postId);
    const title = post.publishedRevisionId
      ? ((await this.#ctx.repo.getRevision(post.publishedRevisionId))?.title ?? null)
      : null;
    const updated = await this.#unpublish(principal, post, blog, 'admin.unpublish_post', meta);
    await this.#notifySafely(async () => {
      await this.#notifications.notify({
        userIds: await approversOf(this.#ctx.repo, blog),
        kind: 'post_unpublished_by_admin',
        actorUserId: principal.userId,
        blogId: blog.id,
        subjectType: 'post',
        subjectId: post.id,
        data: { title },
      });
    });
    return updated;
  }

  async #unpublish(
    principal: Principal,
    post: PostRecord,
    blog: BlogRecord,
    action: 'post.unpublish' | 'admin.unpublish_post',
    meta: Record<string, unknown> = {},
  ): Promise<PostRecord> {
    const { repo, clock, hooks } = this.#ctx;
    if (!post.publishedRevisionId) throw new DomainError('invalid_state', 'post is not published');
    // Before delivery nobody else has a copy: nothing to retract (no Delete).
    const delivered = post.federationState === 'delivered';
    const updated = await repo.updatePost(post.id, {
      status: 'draft',
      publishedRevisionId: null,
      publishedAt: null,
      scheduledAt: null,
      federationState: null,
      federationDueAt: null,
    });
    if (!updated) throw notFound('post');
    await repo.invalidateApprovals(post.id, clock.now());
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action,
      targetType: 'post',
      targetId: post.id,
      revisionId: post.publishedRevisionId,
      metadata: { ...meta, delivered },
    });
    await hooks.emit('post:afterDelete', { post: updated, reason: 'unpublished', delivered });
    return updated;
  }

  /** Soft delete. Published posts need approve rights; drafts only need write rights. */
  async deletePost(principal: Principal, postId: Id): Promise<void> {
    const { repo, clock, hooks } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (post.publishedRevisionId) {
      if (!access.capabilities.has('approve')) {
        throw new DomainError('forbidden', 'missing capability: approve');
      }
    } else {
      assertCanWritePost(access, post, principal);
    }
    const now = clock.now();
    const updated = await repo.updatePost(post.id, { deletedAt: now, scheduledAt: null });
    if (!updated) throw notFound('post');
    await repo.invalidateApprovals(post.id, now);
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'post.delete',
      targetType: 'post',
      targetId: post.id,
    });
    if (post.publishedRevisionId) {
      await hooks.emit('post:afterDelete', {
        post: updated,
        reason: 'deleted',
        delivered: post.federationState === 'delivered',
      });
    }
  }

  async #renameSlug(
    principal: Principal,
    post: PostRecord,
    slug: string,
    baseRevisionId: Id,
  ): Promise<PostRecord> {
    assertUsableSlug(slug);
    if (post.publishedRevisionId || post.publishedAt) {
      throw new DomainError('invalid_state', 'slug cannot change after publishing', {
        reason: 'slug_locked',
      });
    }
    const renamed = await this.#ctx.repo.updatePost(
      post.id,
      { slug },
      { headRevisionId: baseRevisionId },
    );
    if (!renamed) {
      const latest = await this.#ctx.repo.getPost(post.id);
      throw staleBase(latest?.headRevisionId ?? null);
    }
    await audit(this.#ctx, principal, {
      blogId: post.blogId,
      action: 'post.update_slug',
      targetType: 'post',
      targetId: post.id,
      metadata: { from: post.slug, to: slug },
    });
    return renamed;
  }

  async #loadPost(postId: Id): Promise<{ post: PostRecord; blog: BlogRecord }> {
    const { repo } = this.#ctx;
    const post = await repo.getPost(postId);
    if (!post || post.deletedAt) throw notFound('post');
    return { post, blog: await loadBlog(repo, post.blogId) };
  }

  async #requireRevision(id: Id | null): Promise<RevisionRecord> {
    const revision = id ? await this.#ctx.repo.getRevision(id) : null;
    if (!revision) throw notFound('revision');
    return revision;
  }

  async #applyChangeMeta(revisionId: Id, meta: ChangeMeta): Promise<RevisionRecord> {
    const patch: ChangeMeta = {};
    if (meta.changeNote !== undefined) patch.changeNote = meta.changeNote;
    if (meta.changeKind !== undefined) patch.changeKind = meta.changeKind;
    if (Object.keys(patch).length === 0) return this.#requireRevision(revisionId);
    return this.#ctx.repo.updateRevision(revisionId, patch);
  }

  async #insertRevision(
    author: RevisionAuthor,
    post: PostRecord,
    parent: RevisionRecord | null,
    content: DraftContent,
  ): Promise<RevisionRecord> {
    return this.#ctx.repo.insertRevision({
      blogId: post.blogId,
      postId: post.id,
      number: (parent?.number ?? 0) + 1,
      parentId: parent?.id ?? null,
      ...author,
      title: content.title,
      bodyMd: content.bodyMd,
      frontmatterJson: content.frontmatter ?? null,
      contentHash: await contentHash(content),
      changeNote: null,
      changeKind: null,
    });
  }
}

function assertUsableSlug(slug: string): void {
  if (!isValidSlug(slug)) {
    throw new DomainError('validation', 'invalid slug', { field: 'slug' });
  }
  if (isReservedSlug(slug)) {
    throw new DomainError('validation', 'this slug is reserved', {
      field: 'slug',
      reason: 'slug_reserved',
    });
  }
}

type RevisionAuthor = Pick<
  RevisionRecord,
  'authorKind' | 'authorUserId' | 'agentClientId' | 'authorActorUri'
>;

// A human applying an agent's suggestion keeps the agent recorded for AI-involvement display.
const authorOf = (principal: Principal, assistedBy?: string | null): RevisionAuthor => ({
  authorKind: principal.via === 'agent' ? 'agent' : 'human',
  authorUserId: principal.userId,
  agentClientId: agentClientIdOf(principal) ?? assistedBy ?? null,
  authorActorUri: null,
});

const delegateAudit = (delegate: DelegateActor | undefined) =>
  delegate ? { actorUserId: null, actorUri: delegate.actorUri, grantId: delegate.grantId } : {};

function staleBase(headRevisionId: Id | null): DomainError {
  return new DomainError('conflict', 'base revision is not the current head', {
    reason: 'stale_base',
    headRevisionId,
  });
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

/** Only a hash of the token is stored. */
async function ticketKey(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${DELIVER_NOW_KEY_PREFIX}${hex}`;
}

function parseTicket(value: string | null): DeliverNowTicket | null {
  if (!value) return null;
  try {
    const t = JSON.parse(value) as Partial<DeliverNowTicket>;
    if (
      typeof t.postId !== 'string' ||
      typeof t.revisionId !== 'string' ||
      typeof t.clientId !== 'string' ||
      typeof t.userId !== 'string' ||
      typeof t.issuedAt !== 'number'
    ) {
      return null;
    }
    return {
      postId: t.postId,
      revisionId: t.revisionId,
      clientId: t.clientId,
      userId: t.userId,
      issuedAt: t.issuedAt,
      usedAt: typeof t.usedAt === 'number' ? t.usedAt : null,
    };
  } catch {
    return null;
  }
}
