import { DEFAULT_AGENT_POLICY, MAX_GRACE_MINUTES } from '../agent/policy.ts';
import {
  isValidDailyLimit,
  MAX_AGENT_DAILY_LIMIT,
  type AgentDailyLimits,
  type AgentQuotaKind,
} from '../agent/quota.ts';
import { AgentQuotaService, blogDailyLimits, instanceDailyLimits } from './agent-quota-service.ts';
import type { AgentScope } from '../agent/scopes.ts';
import type { Id } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import { agentPrincipal, type Principal } from '../principal.ts';
import type { AgentPolicyRecord } from '../repository.ts';
import { audit } from './audit.ts';
import type { ServiceContext } from './context.ts';
import { getBlogAccess, loadBlog, requireSessionPrincipal } from './permissions.ts';
import { AGENT_QUOTA_ACTIONS } from './post-service.ts';
import type { AgentSitePublish } from '../domain.ts';

export interface AgentPolicyView extends AgentPolicyRecord {
  /** Agent publishes and expedited deliveries in the last 24 hours (the shared quota window). */
  publishedInLast24h: number;
  /** The instance switch for deliver_now; when off the blog setting has no effect. */
  instanceAllowsAgentExpedite: boolean;
  canEdit: boolean;
  /** The instance's per-user daily agent limits (the blog values can only be lower). */
  instanceDailyLimits: AgentDailyLimits;
  /** The limits that apply in this blog (blog values capped by the instance). */
  effectiveDailyLimits: AgentDailyLimits;
  /** Agent operations in this blog in the last 24 hours (all users' agents). */
  usageLast24h: AgentDailyLimits;
}

export interface AgentPolicyPatch {
  autoPublishEnabled?: boolean;
  dailyLimit?: number;
  allowedTopics?: string[] | null;
  graceMinutes?: number;
  agentSitePublish?: AgentSitePublish;
  allowAgentExpedite?: boolean;
  dailyDraftLimit?: number | null;
  dailyReviewLimit?: number | null;
  dailyUploadLimit?: number | null;
  dailyImportLimit?: number | null;
}

const BLOG_LIMIT_FIELDS = {
  dailyDraftLimit: 'drafts',
  dailyReviewLimit: 'reviews',
  dailyUploadLimit: 'uploads',
  dailyImportLimit: 'imports',
} as const satisfies Record<string, AgentQuotaKind>;

const MAX_TOPICS = 50;

/** Per-blog auto-publish policy for agents, plus the audit trail of agent connections. */
export class AgentPolicyService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  async get(principal: Principal, blogId: Id): Promise<AgentPolicyView> {
    const { repo, clock } = this.#ctx;
    const blog = await loadBlog(repo, blogId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('read_drafts')) throw notFound('blog');
    const stored = await repo.getAgentPolicy(blog.id);
    const publishedInLast24h = await repo.countAudit({
      blogId: blog.id,
      action: AGENT_QUOTA_ACTIONS,
      since: new Date(clock.now().getTime() - 24 * 60 * 60 * 1000),
      agentOnly: true,
    });
    const settings = await repo.getInstanceSettings();
    const policy = { ...DEFAULT_AGENT_POLICY, ...stored };
    const instance = instanceDailyLimits(settings);
    return {
      blogId: blog.id,
      updatedAt: null,
      ...policy,
      publishedInLast24h,
      instanceAllowsAgentExpedite: settings.allowAgentExpedite,
      canEdit: access.capabilities.has('manage') && principal.via === 'session',
      instanceDailyLimits: instance,
      effectiveDailyLimits: blogDailyLimits(instance, policy),
      usageLast24h: await new AgentQuotaService(this.#ctx).blogUsage(blog.id),
    };
  }

  /** Blog managers only, and never through an agent token (an agent must not widen its own rights). */
  async update(
    principal: Principal,
    blogId: Id,
    patch: AgentPolicyPatch,
  ): Promise<AgentPolicyView> {
    requireSessionPrincipal(principal, 'changing the agent policy');
    const { repo } = this.#ctx;
    const blog = await loadBlog(repo, blogId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('manage')) throw new DomainError('forbidden', 'manage required');
    if (patch.dailyLimit !== undefined && (patch.dailyLimit < 0 || patch.dailyLimit > 100)) {
      throw new DomainError('validation', 'dailyLimit must be 0..100', { field: 'dailyLimit' });
    }
    if (
      patch.graceMinutes !== undefined &&
      (patch.graceMinutes < 0 || patch.graceMinutes > MAX_GRACE_MINUTES)
    ) {
      throw new DomainError('validation', 'graceMinutes is out of range', {
        field: 'graceMinutes',
      });
    }
    const limits: Partial<Record<keyof typeof BLOG_LIMIT_FIELDS, number | null>> = {};
    const instance = instanceDailyLimits(await repo.getInstanceSettings());
    for (const [field, kind] of Object.entries(BLOG_LIMIT_FIELDS) as Array<
      [keyof typeof BLOG_LIMIT_FIELDS, AgentQuotaKind]
    >) {
      const value = patch[field];
      if (value === undefined) continue;
      if (value !== null && !isValidDailyLimit(value)) {
        throw new DomainError(
          'validation',
          `${field} must be an integer in 0..${MAX_AGENT_DAILY_LIMIT}`,
          {
            field,
          },
        );
      }
      // A blog can only be stricter than the instance.
      if (value !== null && value > instance[kind]) {
        throw new DomainError(
          'validation',
          `${field} cannot exceed the instance limit (${instance[kind]})`,
          { field, reason: 'exceeds_instance_limit', max: instance[kind] },
        );
      }
      limits[field] = value;
    }
    let allowedTopics = patch.allowedTopics;
    if (allowedTopics) {
      allowedTopics = [
        ...new Set(allowedTopics.map((t) => t.trim().toLowerCase()).filter(Boolean)),
      ];
      if (allowedTopics.length > MAX_TOPICS) {
        throw new DomainError('validation', `at most ${MAX_TOPICS} topics`, {
          field: 'allowedTopics',
        });
      }
    }
    await repo.upsertAgentPolicy(blog.id, {
      ...(patch.autoPublishEnabled !== undefined && {
        autoPublishEnabled: patch.autoPublishEnabled,
      }),
      ...(patch.dailyLimit !== undefined && { dailyLimit: patch.dailyLimit }),
      ...(patch.graceMinutes !== undefined && { graceMinutes: patch.graceMinutes }),
      ...(patch.agentSitePublish !== undefined && { agentSitePublish: patch.agentSitePublish }),
      ...(patch.allowAgentExpedite !== undefined && {
        allowAgentExpedite: patch.allowAgentExpedite,
      }),
      ...(allowedTopics !== undefined && {
        allowedTopics: allowedTopics && allowedTopics.length > 0 ? allowedTopics : null,
      }),
      ...limits,
      updatedByUserId: principal.userId,
    });
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'agent_policy.update',
      targetType: 'blog',
      targetId: blog.id,
      metadata: { ...patch },
    });
    return this.get(principal, blog.id);
  }

  /** Audit trail for a consent the user granted (one entry per blog). */
  async recordConnection(
    principal: Principal,
    input: { clientId: string; blogIds: Id[]; scopes: AgentScope[]; action: 'connect' | 'revoke' },
  ): Promise<void> {
    const actor = agentPrincipal(principal.userId, input.clientId);
    for (const blogId of input.blogIds.length > 0 ? input.blogIds : [null]) {
      await audit(this.#ctx, actor, {
        blogId,
        action: `agent.${input.action}`,
        targetType: 'agent',
        targetId: input.clientId,
        metadata: { scopes: input.scopes },
      });
    }
  }
}
