import type { Id } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import type { RemoteActorRecord } from '../follow/repository.ts';
import { NotificationService } from '../notifications/notification-service.ts';
import type { Principal } from '../principal.ts';
import type { AdminService } from '../admin/admin-service.ts';
import { audit } from '../services/audit.ts';
import type { ServiceContext } from '../services/context.ts';
import { requireInstanceAdmin, requireSessionPrincipal } from '../services/permissions.ts';
import type { PostService } from '../services/post-service.ts';
import {
  hostMatchesDomain,
  hostnameOf,
  matchesBlockRules,
  normalizeActorUri,
  normalizeDomain,
  type BlockRule,
} from './match.ts';
import {
  REPORT_REASONS,
  type DomainBlockRecord,
  type NewReport,
  type ReportReason,
  type ReportRecord,
  type ReportResolutionAction,
  type ReportStatus,
  type UserBlockRecord,
} from './repository.ts';

/** Blocks one user may keep (accounts and servers together). */
export const MAX_USER_BLOCKS = 1000;
export const MAX_REPORT_COMMENT = 1000;
export const MAX_DOMAIN_BLOCK_REASON = 500;
/** Report flood control per reporter (design §7.6). */
export const REPORT_LIMITS = [
  { windowMs: 60 * 60 * 1000, max: 5 },
  { windowMs: 24 * 60 * 60 * 1000, max: 20 },
] as const;

export type BlockInput = { remoteActorId: Id } | { target: string };

export type ReportTargetInput =
  | { type: 'post'; postId: Id }
  | { type: 'remote_actor'; remoteActorId: Id }
  /** A remote post in the reporter's own timeline. */
  | { type: 'remote_object'; inboxItemId: Id };

export interface ReportInput {
  target: ReportTargetInput;
  reason: ReportReason;
  comment?: string | null;
}

/** What a reporter gets back: nothing about other people's reports. */
export interface ReportReceipt {
  id: Id;
  /** false: the reporter had already reported the same thing (still open). */
  created: boolean;
  createdAt: Date;
}

export type AdminReportAction =
  | 'resolve'
  | 'dismiss'
  | 'unpublish_post'
  | 'suspend_user'
  | 'block_domain';

export interface ReportView extends ReportRecord {
  reporter: { id: Id; name: string } | null;
  targetUser: { id: Id; name: string; status: string } | null;
  resolvedBy: { id: Id; name: string } | null;
  /** Current state of a reported post. */
  postState: 'published' | 'unpublished' | 'deleted' | null;
  /** The target's server is suspended by the instance. */
  domainBlocked: boolean;
}

const ACTION_OF: Record<AdminReportAction, ReportResolutionAction> = {
  resolve: 'none',
  dismiss: 'none',
  unpublish_post: 'unpublish_post',
  suspend_user: 'suspend_user',
  block_domain: 'block_domain',
};

const hostOfUri = (uri: string | null | undefined): string | null => {
  if (!uri) return null;
  try {
    return hostnameOf(new URL(uri));
  } catch {
    return null;
  }
};

const cleanText = (value: string | null | undefined, max: number, field: string) => {
  const text = value?.trim() ?? '';
  if (text.length > max) {
    throw new DomainError('validation', `${field} must be at most ${max} characters`, {
      reason: `${field}_too_long`,
    });
  }
  return text || null;
};

/**
 * Moderation (design §7.6): users block remote accounts and servers, report content, and
 * instance admins handle reports and suspend servers.
 */
export class ModerationService {
  readonly #ctx: ServiceContext;
  readonly #posts: PostService;
  readonly #admin: AdminService;
  readonly #notifications: NotificationService;

  constructor(ctx: ServiceContext, posts: PostService, admin: AdminService) {
    this.#ctx = ctx;
    this.#posts = posts;
    this.#admin = admin;
    this.#notifications = new NotificationService(ctx);
  }

  // ---- rules other components enforce ----

  /** The servers the instance suspended, as block rules. */
  async instanceRules(): Promise<BlockRule[]> {
    return (await this.#ctx.repo.listDomainBlocks()).map((b) => ({
      kind: 'domain',
      value: b.domain,
    }));
  }

  /** The user's own blocks plus the instance's suspended servers. */
  async rulesFor(userId: Id): Promise<BlockRule[]> {
    const [own, instance] = await Promise.all([
      this.#ctx.repo.listUserBlocks(userId),
      this.instanceRules(),
    ]);
    return [...own.map((b) => ({ kind: b.kind, value: b.value })), ...instance];
  }

  // ---- blocks of a user ----

  async listBlocks(principal: Principal): Promise<UserBlockRecord[]> {
    requireSessionPrincipal(principal, 'listing blocks');
    return this.#ctx.repo.listUserBlocks(principal.userId);
  }

  /**
   * Blocks a remote account (by stored id, URL or @user@host) or a whole server (host name).
   * The account / server can no longer follow the user's blog (existing followers are
   * removed), the user stops following it, and it disappears from the user's timeline.
   */
  async block(
    principal: Principal,
    input: BlockInput,
    options: { origin?: string } = {},
  ): Promise<UserBlockRecord> {
    requireSessionPrincipal(principal, 'blocking');
    const { repo } = this.#ctx;
    const rule = await this.#ruleOf(input);
    const ownHost = options.origin ? hostOfUri(options.origin) : null;
    const host = rule.kind === 'domain' ? rule.value : hostOfUri(rule.value);
    if (
      ownHost &&
      host &&
      (host === ownHost || (rule.kind === 'domain' && hostMatchesDomain(ownHost, rule.value)))
    ) {
      throw new DomainError('validation', 'accounts of this instance cannot be blocked here', {
        reason: 'local_target',
      });
    }
    if ((await repo.countUserBlocks(principal.userId)) >= MAX_USER_BLOCKS) {
      throw new DomainError('invalid_state', `at most ${MAX_USER_BLOCKS} blocks per user`, {
        reason: 'too_many_blocks',
      });
    }
    const block = await repo.insertUserBlock({ userId: principal.userId, ...rule });
    const removed = await this.#applyUserBlock(principal, rule);
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'user.block',
      targetType: `block_${rule.kind}`,
      targetId: block.id,
      metadata: { kind: rule.kind, value: rule.value, ...removed },
    });
    return block;
  }

  async unblock(principal: Principal, blockId: Id): Promise<void> {
    requireSessionPrincipal(principal, 'unblocking');
    // Scoped to the user: another user's block id is simply not found.
    const removed = await this.#ctx.repo.deleteUserBlock(blockId, principal.userId);
    if (!removed) throw notFound('block');
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'user.unblock',
      targetType: `block_${removed.kind}`,
      targetId: removed.id,
      metadata: { kind: removed.kind, value: removed.value },
    });
  }

  async #ruleOf(input: BlockInput): Promise<BlockRule> {
    const { repo, federation } = this.#ctx;
    if ('remoteActorId' in input) {
      const actor = await repo.getRemoteActor(input.remoteActorId);
      if (!actor) throw notFound('remote actor');
      return { kind: 'actor', value: normalizeActorUri(actor.uri) ?? actor.uri };
    }
    const target = input.target.trim();
    if (!target) throw new DomainError('validation', 'block target is required');
    if (/^https?:\/\//i.test(target) || /^@?[^@\s/]+@[^@\s/]+$/.test(target)) {
      // An account: profile URLs and @user@host are resolved to the actor's own URI.
      let actor: RemoteActorRecord | null = null;
      if (federation) {
        try {
          actor = await federation.resolveActor(target);
        } catch (error) {
          if (!/^https?:/i.test(target)) throw error;
        }
      }
      const uri = normalizeActorUri(actor?.uri ?? target);
      if (!uri) {
        throw new DomainError('validation', 'expected @user@host, an account URL or a host name', {
          reason: 'invalid_block_target',
        });
      }
      return { kind: 'actor', value: uri };
    }
    const domain = normalizeDomain(target);
    if (!domain) {
      throw new DomainError('validation', 'expected @user@host, an account URL or a host name', {
        reason: 'invalid_block_target',
      });
    }
    return { kind: 'domain', value: domain };
  }

  /** Unfollows, timeline cleanup and follower removal for a new block of the user. */
  async #applyUserBlock(
    principal: Principal,
    rule: BlockRule,
  ): Promise<{ unfollowed: number; removedFollowers: number }> {
    const { repo, federation } = this.#ctx;
    const follows = (await repo.listFollowsByUser(principal.userId)).filter(
      (f) => f.remoteActorId !== null,
    );
    const actors = await repo.getRemoteActors(follows.map((f) => f.remoteActorId!));
    const matching = actors.filter((a) => matchesBlockRules(a.uri, [rule]));
    const own = await repo.findActorByUserId(principal.userId);
    let unfollowed = 0;
    for (const actor of matching) {
      const follow = follows.find((f) => f.remoteActorId === actor.id);
      if (!follow) continue;
      if (own && federation) {
        try {
          await federation.sendUnfollow({
            follower: own,
            target: actor,
            activityUri: follow.activityUri,
          });
        } catch (error) {
          console.error('undo follow delivery failed', error);
        }
      }
      await repo.deleteFollow(follow.id);
      unfollowed += 1;
    }
    const delivered =
      rule.kind === 'domain'
        ? await repo.listRemoteActorsOnDomain(rule.value)
        : actors.filter((a) => matchesBlockRules(a.uri, [rule]));
    const byUri = rule.kind === 'actor' ? await repo.findRemoteActorByUri(rule.value) : null;
    const timeline = [...delivered, ...(byUri ? [byUri] : [])];
    if (timeline.length > 0) {
      await repo.deleteInboxItemsOfRemoteActors(timeline, principal.userId);
    }
    let removedFollowers = 0;
    if (own && federation) {
      removedFollowers = await federation.removeBlockedFollowers({ localActorId: own.id, rule });
    }
    return { unfollowed, removedFollowers };
  }

  // ---- reports ----

  async report(principal: Principal, input: ReportInput): Promise<ReportReceipt> {
    requireSessionPrincipal(principal, 'reporting');
    if (!REPORT_REASONS.includes(input.reason)) {
      throw new DomainError('validation', 'unknown report reason', { reason: 'invalid_reason' });
    }
    const comment = cleanText(input.comment, MAX_REPORT_COMMENT, 'comment');
    if (input.reason === 'other' && !comment) {
      throw new DomainError('validation', 'describe the problem when the reason is "other"', {
        reason: 'comment_required',
      });
    }
    const { repo, clock } = this.#ctx;
    const now = clock.now();
    const target = await this.#reportTarget(principal, input.target);
    const report: NewReport = {
      ...target,
      reporterUserId: principal.userId,
      reason: input.reason,
      comment,
      createdAt: now,
    };
    const result = await repo.insertReport(
      report,
      REPORT_LIMITS.map((w) => ({ since: new Date(now.getTime() - w.windowMs), max: w.max })),
    );
    if (result.status === 'rate_limited') {
      throw new DomainError('rate_limited', 'too many reports; try again later', {
        reason: 'report_limit',
        retry_after: 60 * 60,
      });
    }
    if (result.status === 'duplicate') {
      return { id: result.report.id, created: false, createdAt: result.report.createdAt };
    }
    const created = result.report;
    await audit(this.#ctx, principal, {
      blogId: created.blogId,
      action: 'report.create',
      targetType: 'report',
      targetId: created.id,
      metadata: { targetType: created.targetType, reason: created.reason },
    });
    try {
      await this.#notifications.notifyInstanceAdmins({
        kind: 'report_created',
        actorUserId: principal.userId,
        subjectType: 'report',
        subjectId: created.id,
        data: {
          targetType: created.targetType,
          reason: created.reason,
          title: created.snapshot?.title ?? created.snapshot?.handle ?? null,
        },
      });
    } catch (error) {
      console.error('report notification failed', error);
    }
    return { id: created.id, created: true, createdAt: created.createdAt };
  }

  async #reportTarget(
    principal: Principal,
    target: ReportTargetInput,
  ): Promise<Omit<NewReport, 'reporterUserId' | 'reason' | 'comment' | 'createdAt'>> {
    const { repo } = this.#ctx;
    const none = { postId: null, blogId: null, targetUserId: null, remoteActorId: null };
    if (target.type === 'post') {
      const post = await repo.getPost(target.postId);
      // Only what anyone can see: published, not deleted.
      if (!post || post.deletedAt || !post.publishedRevisionId) throw notFound('post');
      const [revision, actor] = await Promise.all([
        repo.getRevision(post.publishedRevisionId),
        repo.getActor(post.ownerActorId),
      ]);
      const targetUserId = post.authorUserId ?? actor?.userId ?? null;
      if (targetUserId === principal.userId) {
        throw new DomainError('validation', 'you cannot report your own post', {
          reason: 'own_content',
        });
      }
      return {
        ...none,
        targetType: 'post',
        targetKey: post.id,
        postId: post.id,
        blogId: post.blogId,
        targetUserId,
        targetHost: null,
        snapshot: {
          title: revision?.title ?? null,
          url: actor ? `/@${actor.handle}/${post.slug}` : null,
          handle: actor?.handle ?? null,
        },
      };
    }
    if (target.type === 'remote_actor') {
      const actor = await repo.getRemoteActor(target.remoteActorId);
      if (!actor) throw notFound('remote actor');
      return {
        ...none,
        targetType: 'remote_actor',
        targetKey: actor.uri,
        remoteActorId: actor.id,
        targetHost: hostOfUri(actor.uri),
        snapshot: {
          handle: actor.handle ? `@${actor.handle}@${actor.host}` : null,
          name: actor.displayName,
          url: actor.url ?? actor.uri,
          uri: actor.uri,
        },
      };
    }
    const item = await repo.getInboxItem(target.inboxItemId);
    // Timeline items are per user: someone else's item is not found (no IDOR).
    if (!item || item.userId !== principal.userId) throw notFound('timeline item');
    const author =
      (item.authorUri ? await repo.findRemoteActorByUri(item.authorUri) : null) ??
      (item.remoteActorId ? await repo.getRemoteActor(item.remoteActorId) : null);
    return {
      ...none,
      targetType: 'remote_object',
      targetKey: item.objectUri,
      remoteActorId: author?.id ?? null,
      targetHost: hostOfUri(item.authorUri ?? author?.uri ?? item.objectUri),
      snapshot: {
        title: item.title,
        url: item.url ?? item.objectUri,
        summary: item.summary?.slice(0, 500) ?? null,
        uri: item.objectUri,
        handle: author?.handle ? `@${author.handle}@${author.host}` : (item.authorUri ?? null),
      },
    };
  }

  async listReports(
    principal: Principal,
    query: { status?: ReportStatus; limit?: number; offset?: number } = {},
  ): Promise<{ reports: ReportView[]; total: number; openCount: number }> {
    await this.#requireAdmin(principal, 'listing reports');
    const { repo } = this.#ctx;
    const [reports, total, openCount, domainRules] = await Promise.all([
      repo.listReports({
        ...(query.status && { status: query.status }),
        limit: Math.min(Math.max(query.limit ?? 50, 1), 200),
        offset: Math.max(query.offset ?? 0, 0),
      }),
      repo.countReports(query.status),
      repo.countReports('open'),
      this.instanceRules(),
    ]);
    const userIds = [
      ...new Set(
        reports.flatMap((r) =>
          [r.reporterUserId, r.targetUserId, r.resolvedByUserId].filter((v): v is Id => v !== null),
        ),
      ),
    ];
    const users = new Map(
      (await Promise.all(userIds.map((id) => repo.getUser(id))))
        .filter((u) => u !== null)
        .map((u) => [u.id, u]),
    );
    const posts = new Map(
      (
        await Promise.all(
          [...new Set(reports.flatMap((r) => (r.postId ? [r.postId] : [])))].map((id) =>
            repo.getPost(id),
          ),
        )
      )
        .filter((p) => p !== null)
        .map((p) => [p.id, p]),
    );
    const named = (id: Id | null) => {
      const user = id ? users.get(id) : undefined;
      return user ? { id: user.id, name: user.name } : null;
    };
    return {
      reports: reports.map((r) => {
        const post = r.postId ? posts.get(r.postId) : undefined;
        const target = r.targetUserId ? users.get(r.targetUserId) : undefined;
        return {
          ...r,
          reporter: named(r.reporterUserId),
          targetUser: target ? { id: target.id, name: target.name, status: target.status } : null,
          resolvedBy: named(r.resolvedByUserId),
          postState:
            r.targetType !== 'post'
              ? null
              : !post || post.deletedAt
                ? 'deleted'
                : post.publishedRevisionId
                  ? 'published'
                  : 'unpublished',
          domainBlocked:
            r.targetHost !== null &&
            domainRules.some((rule) => hostMatchesDomain(r.targetHost!, rule.value)),
        };
      }),
      total,
      openCount,
    };
  }

  /**
   * Handles an open report: closes it (and every other open report of the same thing) after
   * doing what the admin chose.
   */
  async resolveReport(
    principal: Principal,
    reportId: Id,
    input: { action: AdminReportAction; note?: string | null },
    options: { origin?: string } = {},
  ): Promise<ReportRecord> {
    await this.#requireAdmin(principal, 'handling reports');
    const { repo, clock } = this.#ctx;
    const report = await repo.getReport(reportId);
    if (!report) throw notFound('report');
    if (report.status !== 'open') {
      throw new DomainError('invalid_state', 'the report is already closed', {
        reason: 'report_closed',
      });
    }
    const note = cleanText(input.note, MAX_REPORT_COMMENT, 'note');
    switch (input.action) {
      case 'unpublish_post': {
        if (report.targetType !== 'post' || !report.postId) {
          throw new DomainError('validation', 'only post reports can unpublish', {
            reason: 'not_a_post',
          });
        }
        const post = await repo.getPost(report.postId);
        if (post && !post.deletedAt && post.publishedRevisionId) {
          await this.#posts.unpublishAsAdmin(principal, post.id, { reportId: report.id });
        }
        break;
      }
      case 'suspend_user': {
        if (!report.targetUserId) {
          throw new DomainError('validation', 'the report names no local user', {
            reason: 'no_target_user',
          });
        }
        const user = await repo.getUser(report.targetUserId);
        if (user && user.status === 'active') {
          await this.#admin.updateUser(principal, user.id, { status: 'suspended' });
        }
        break;
      }
      case 'block_domain': {
        if (!report.targetHost) {
          throw new DomainError('validation', 'the report names no remote server', {
            reason: 'no_target_host',
          });
        }
        const blocked = (await this.instanceRules()).some((rule) =>
          hostMatchesDomain(report.targetHost!, rule.value),
        );
        if (!blocked) {
          await this.blockDomain(
            principal,
            { domain: report.targetHost, reason: note ?? `report ${report.id}` },
            options,
          );
        }
        break;
      }
      case 'resolve':
      case 'dismiss':
        break;
      default:
        throw new DomainError('validation', 'unknown action');
    }
    const closed = await repo.closeReports(
      { targetType: report.targetType, targetKey: report.targetKey },
      {
        status: input.action === 'dismiss' ? 'dismissed' : 'resolved',
        resolutionAction: ACTION_OF[input.action],
        resolutionNote: note,
        resolvedByUserId: principal.userId,
        resolvedAt: clock.now(),
      },
    );
    await audit(this.#ctx, principal, {
      blogId: report.blogId,
      action: 'admin.resolve_report',
      targetType: 'report',
      targetId: report.id,
      metadata: { action: input.action, closed: closed.map((r) => r.id) },
    });
    return closed.find((r) => r.id === report.id) ?? (await repo.getReport(report.id)) ?? report;
  }

  // ---- servers suspended by the instance ----

  async listDomainBlocks(principal: Principal): Promise<DomainBlockRecord[]> {
    await this.#requireAdmin(principal, 'listing blocked servers');
    return this.#ctx.repo.listDomainBlocks();
  }

  /**
   * Suspends a server: nothing is accepted from it or delivered to it (the ActivityPub plugin
   * enforces that), its followers of local blogs are removed and local users stop following
   * its accounts.
   */
  async blockDomain(
    principal: Principal,
    input: { domain: string; reason?: string | null },
    options: { origin?: string } = {},
  ): Promise<{ block: DomainBlockRecord; removedFollows: number; removedFollowers: number }> {
    await this.#requireAdmin(principal, 'blocking servers');
    const { repo, federation } = this.#ctx;
    const domain = normalizeDomain(input.domain);
    if (!domain) {
      throw new DomainError('validation', 'expected a host name such as example.com', {
        reason: 'invalid_domain',
      });
    }
    const ownHost = options.origin ? hostOfUri(options.origin) : null;
    if (ownHost && hostMatchesDomain(ownHost, domain)) {
      throw new DomainError('validation', 'this instance cannot block itself', {
        reason: 'own_domain',
      });
    }
    const reason = cleanText(input.reason, MAX_DOMAIN_BLOCK_REASON, 'reason');
    const block = await repo.insertDomainBlock({
      domain,
      severity: 'suspend',
      reason,
      createdByUserId: principal.userId,
    });
    if (!block) {
      throw new DomainError('conflict', 'the server is already blocked', {
        reason: 'already_blocked',
      });
    }
    const actors = await repo.listRemoteActorsOnDomain(domain);
    // Suspended: nothing is sent there, not even an Undo of the follows.
    const removedFollows = await repo.deleteFollowsOfRemoteActors(actors.map((a) => a.id));
    if (actors.length > 0) await repo.deleteInboxItemsOfRemoteActors(actors);
    const removedFollowers = federation
      ? await federation.removeBlockedFollowers({
          localActorId: null,
          rule: { kind: 'domain', value: domain },
        })
      : 0;
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'admin.block_domain',
      targetType: 'domain_block',
      targetId: block.id,
      metadata: { domain, removedFollows, removedFollowers },
    });
    return { block, removedFollows, removedFollowers };
  }

  async unblockDomain(principal: Principal, id: Id): Promise<void> {
    await this.#requireAdmin(principal, 'unblocking servers');
    const removed = await this.#ctx.repo.deleteDomainBlock(id);
    if (!removed) throw notFound('domain block');
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'admin.unblock_domain',
      targetType: 'domain_block',
      targetId: id,
      metadata: { domain: removed.domain },
    });
  }

  async #requireAdmin(principal: Principal, action: string): Promise<void> {
    requireSessionPrincipal(principal, action);
    await requireInstanceAdmin(this.#ctx.repo, principal);
  }
}
