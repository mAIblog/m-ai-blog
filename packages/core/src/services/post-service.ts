import type { ChangeKind, Id } from '../domain.ts';
import { DomainError, isDomainError, notFound } from '../errors.ts';
import { agentClientIdOf, agentPrincipal, type Principal } from '../principal.ts';
import type {
  ApprovalRecord,
  BlogRecord,
  PostRecord,
  PostVisibility,
  RevisionRecord,
} from '../repository.ts';
import { contentHash, generateSlug, isReservedSlug, isValidSlug } from '../util.ts';
import { DEFAULT_AGENT_POLICY, evaluateAgentPolicy, topicsOf } from '../agent/policy.ts';
import { NotificationService } from '../notifications/notification-service.ts';
import { audit } from './audit.ts';
import type { ServiceContext } from './context.ts';
import {
  approversOf,
  assertCanWritePost,
  getBlogAccess,
  loadBlog,
  requireBlogCapability,
  requireSessionPrincipal,
} from './permissions.ts';

/** Cloudflare Queues caps message delay at 12 hours; longer waits are re-enqueued. */
export const MAX_QUEUE_DELAY_SECONDS = 12 * 60 * 60;

/** Audit action of agent publishes; also the source of the daily quota. */
export const AGENT_PUBLISH_ACTION = 'post.agent_publish';
/** A reserved agent publish that failed afterwards; does not count against the quota. */
export const AGENT_PUBLISH_ABORTED_ACTION = 'post.agent_publish.aborted';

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

export interface ApproveResult {
  post: PostRecord;
  approval: ApprovalRecord;
  dispatch: 'queue' | 'immediate' | 'none';
  publish?: PublishOutcome;
}

export class PostService {
  readonly #ctx: ServiceContext;
  readonly #notifications: NotificationService;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
    this.#notifications = new NotificationService(ctx);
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
    const post = await repo.createPost({
      blogId: blog.id,
      ownerActorId: blog.actorId,
      authorUserId: principal.userId,
      slug,
    });
    const revision = await this.#insertRevision(authorOf(principal), post, null, {
      title: input.title,
      bodyMd: input.bodyMd,
      frontmatter: input.frontmatter,
    });
    const updated = await repo.updatePost(post.id, { headRevisionId: revision.id });
    if (!updated) throw notFound('post');
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'post.create_draft',
      targetType: 'post',
      targetId: post.id,
      revisionId: revision.id,
      revisionHash: revision.contentHash,
    });
    return { post: updated, revision };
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
    const revision = await this.#applyChangeMeta(input.revisionId, input);
    const updated = await repo.updatePost(
      post.id,
      { status: 'awaiting_approval' },
      { headRevisionId: input.revisionId, status: ['draft'] },
    );
    if (!updated) throw new DomainError('conflict', 'post changed concurrently');
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: delegate ? 'post.delegated_request_review' : 'post.request_review',
      targetType: 'post',
      targetId: post.id,
      revisionId: revision.id,
      revisionHash: revision.contentHash,
      ...delegateAudit(delegate),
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
    const updated = await repo.updatePost(
      post.id,
      { status: 'scheduled', scheduledAt },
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
    return {
      approval,
      ...(await this.#dispatchPublish(updated, revision.id, scheduledAt, now, { agent: true })),
    };
  }

  /**
   * Human approval of a specific revision (web session only). Schedules the publish after the
   * instance grace period; the approval is void as soon as the head moves.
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
    const earliest = new Date(now.getTime() + settings.publishGraceMinutes * 60_000);
    const scheduledAt =
      input.publishAt && input.publishAt.getTime() > earliest.getTime()
        ? input.publishAt
        : earliest;

    const revision = await this.#applyChangeMeta(input.revisionId, input);
    const approval = await repo.insertApproval({
      blogId: blog.id,
      revisionId: revision.id,
      approvedBy: principal.userId,
    });
    const updated = await repo.updatePost(
      post.id,
      { status: 'scheduled', scheduledAt },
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
      metadata: { scheduledAt: scheduledAt.toISOString() },
    });

    return { approval, ...(await this.#dispatchPublish(updated, revision.id, scheduledAt, now)) };
  }

  /**
   * Agent publishing under the blog's auto-publish policy (design §5). Never immediate: the
   * post is scheduled after the policy grace period so a human can still cancel it.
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
    if (post.headRevisionId !== input.revisionId) throw staleBase(post.headRevisionId);
    if (post.status !== 'draft' && post.status !== 'awaiting_approval') {
      throw new DomainError('invalid_state', `cannot publish from ${post.status}`);
    }
    if (post.publishedRevisionId === input.revisionId) {
      throw new DomainError('invalid_state', 'revision is already published');
    }
    const head = await this.#requireRevision(input.revisionId);
    const policy = { ...DEFAULT_AGENT_POLICY, ...(await repo.getAgentPolicy(blog.id)) };
    const now = clock.now();
    const publishedInLast24h = await repo.countAudit({
      blogId: blog.id,
      action: AGENT_PUBLISH_ACTION,
      since: new Date(now.getTime() - 24 * 60 * 60 * 1000),
    });
    const decision = evaluateAgentPolicy(policy, {
      clientId: principal.agentClientId,
      topics: topicsOf(head.frontmatterJson),
      publishedInLast24h,
    });
    if (!decision.allowed) {
      throw new DomainError('forbidden', decision.message, {
        reason: 'agent_policy',
        rule: decision.rule,
      });
    }

    const settings = await repo.getInstanceSettings();
    const graceMinutes = Math.max(policy.graceMinutes, settings.publishGraceMinutes);
    const scheduledAt = new Date(now.getTime() + graceMinutes * 60_000);
    // The count above is only a fast path; the reservation is the authoritative quota check.
    const reservation = await repo.reserveAuditQuota({
      entry: {
        blogId: blog.id,
        actorUserId: principal.userId,
        agentClientId: principal.agentClientId,
        action: AGENT_PUBLISH_ACTION,
        targetType: 'post',
        targetId: post.id,
        revisionId: head.id,
        revisionHash: head.contentHash,
        metadata: { scheduledAt: scheduledAt.toISOString(), graceMinutes },
      },
      since: new Date(now.getTime() - 24 * 60 * 60 * 1000),
      limit: policy.dailyLimit,
    });
    if (!reservation) {
      throw new DomainError('forbidden', `daily limit reached (${policy.dailyLimit} per 24h)`, {
        reason: 'agent_policy',
        rule: 'daily_limit',
      });
    }
    try {
      const revision = await this.#applyChangeMeta(head.id, input);
      const approval = await repo.insertApproval({
        blogId: blog.id,
        revisionId: revision.id,
        approvedBy: principal.userId,
        agentClientId: principal.agentClientId,
      });
      const updated = await repo.updatePost(
        post.id,
        { status: 'scheduled', scheduledAt },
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
        ...(await this.#dispatchPublish(updated, revision.id, scheduledAt, now, { agent: true })),
      };
    } catch (error) {
      await repo.releaseAuditQuota(reservation, AGENT_PUBLISH_ABORTED_ACTION);
      throw error;
    }
  }

  async #dispatchPublish(
    post: PostRecord,
    revisionId: Id,
    scheduledAt: Date,
    now: Date,
    options: { agent?: boolean } = {},
  ): Promise<Omit<ApproveResult, 'approval'>> {
    const job = { type: 'post.publish' as const, postId: post.id, revisionId };
    // Immediate mode is a local-dev shortcut for human approval; agents always keep the grace period.
    if (this.#ctx.config.publishMode === 'immediate' && !options.agent) {
      const publish = await this.executePublish(job, { ignoreSchedule: true });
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
      { status: 'draft', scheduledAt: null },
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
   * Publishes a scheduled post right away, skipping the rest of the grace period (web session
   * and approve capability only). Also allowed for posts scheduled by the agent policy: a human
   * pressing the button is an approval of its own. The delayed queue job still arrives later
   * and is skipped by executePublish, since the post is no longer `scheduled`.
   */
  async publishNow(principal: Principal, postId: Id): Promise<PostWithRevision> {
    requireSessionPrincipal(principal, 'publish now');
    const { repo } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    await requireBlogCapability(repo, blog, principal, 'approve');
    if (post.status !== 'scheduled') {
      throw new DomainError('invalid_state', `cannot publish now from ${post.status}`);
    }
    const revisionId = post.headRevisionId;
    const approval = revisionId ? await repo.findActiveApproval(revisionId) : null;
    if (!revisionId || !approval) {
      throw new DomainError('conflict', 'the approval is no longer valid', {
        reason: 'approval_stale',
        headRevisionId: revisionId,
      });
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
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'post.publish_now',
      targetType: 'post',
      targetId: post.id,
      revisionId: outcome.revision.id,
      revisionHash: outcome.revision.contentHash,
      metadata: {
        approvalId: approval.id,
        scheduledAt: post.scheduledAt?.toISOString() ?? null,
        ...(approval.agentClientId && { scheduledByAgent: approval.agentClientId }),
      },
    });
    return { post: outcome.post, revision: outcome.revision };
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
    if (!approval) return { status: 'skipped', reason: 'approval_missing' };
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
      publishedAt: current.publishedAt ?? now,
    });
    const previousRevisionId = post.publishedRevisionId;
    const updated = await repo.updatePost(
      post.id,
      {
        status: 'published',
        publishedRevisionId: revision.id,
        publishedAt: post.publishedAt ?? now,
        scheduledAt: null,
      },
      { headRevisionId: revision.id, status: ['scheduled'] },
    );
    if (!updated) return { status: 'skipped', reason: 'concurrent_change' };

    await audit(
      this.#ctx,
      approval.agentClientId ? agentPrincipal(approval.approvedBy, approval.agentClientId) : null,
      {
        blogId: post.blogId,
        actorUserId: approval.approvedBy,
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
          userIds: [post.authorUserId, approval.approvedBy].filter((id): id is Id => !!id),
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
    return { status: 'published', post: updated, revision };
  }

  async unpublish(principal: Principal, postId: Id): Promise<PostRecord> {
    const { repo, clock, hooks } = this.#ctx;
    const { post, blog } = await this.#loadPost(postId);
    await requireBlogCapability(repo, blog, principal, 'approve');
    if (!post.publishedRevisionId) throw new DomainError('invalid_state', 'post is not published');
    const updated = await repo.updatePost(post.id, {
      status: 'draft',
      publishedRevisionId: null,
      publishedAt: null,
      scheduledAt: null,
    });
    if (!updated) throw notFound('post');
    await repo.invalidateApprovals(post.id, clock.now());
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'post.unpublish',
      targetType: 'post',
      targetId: post.id,
      revisionId: post.publishedRevisionId,
    });
    await hooks.emit('post:afterDelete', { post: updated, reason: 'unpublished' });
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
      await hooks.emit('post:afterDelete', { post: updated, reason: 'deleted' });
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
