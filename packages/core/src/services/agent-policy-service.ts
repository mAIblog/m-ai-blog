import { DEFAULT_AGENT_POLICY, MAX_GRACE_MINUTES } from '../agent/policy.ts';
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
}

export interface AgentPolicyPatch {
  autoPublishEnabled?: boolean;
  dailyLimit?: number;
  allowedTopics?: string[] | null;
  graceMinutes?: number;
  agentSitePublish?: AgentSitePublish;
  allowAgentExpedite?: boolean;
}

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
    return {
      blogId: blog.id,
      updatedAt: null,
      ...DEFAULT_AGENT_POLICY,
      ...stored,
      publishedInLast24h,
      instanceAllowsAgentExpedite: settings.allowAgentExpedite,
      canEdit: access.capabilities.has('manage') && principal.via === 'session',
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
