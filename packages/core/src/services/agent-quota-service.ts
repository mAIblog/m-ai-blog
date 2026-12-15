import {
  AGENT_QUOTA_ACTIONS_BY_KIND,
  AGENT_QUOTA_KINDS,
  AGENT_QUOTA_WINDOW_MS,
  effectiveLimit,
  kindOfAuditAction,
  RateLimitError,
  type AgentDailyLimits,
  type AgentQuotaKind,
  type RateLimitDetails,
} from '../agent/quota.ts';
import { DEFAULT_AGENT_POLICY } from '../agent/policy.ts';
import type { Id } from '../domain.ts';
import type { Principal } from '../principal.ts';
import type { AgentPolicyRecord, AgentUsageRow, InstanceSettingsRecord } from '../repository.ts';
import { audit } from './audit.ts';
import type { ServiceContext } from './context.ts';

export const RATE_LIMITED_ACTION = 'agent.rate_limited';

/** One audit row per connection, limit and kind within this many seconds (no audit flooding). */
const AUDIT_DEDUPE_SECONDS = 5 * 60;

export interface AgentUsageView {
  windowHours: number;
  /** Per-user limits (instance settings); every agent of the user counts together. */
  limits: AgentDailyLimits;
  /** Usage of all the user's agents in the window. */
  used: AgentDailyLimits;
  /** Usage per agent client id (only clients with any usage). */
  byClient: Record<string, AgentDailyLimits>;
  /** When the oldest counted operation of each kind leaves the window (null: nothing counted). */
  nextReleaseAt: Record<AgentQuotaKind, Date | null>;
}

const zero = (): AgentDailyLimits => ({
  drafts: 0,
  reviews: 0,
  publishes: 0,
  uploads: 0,
  imports: 0,
});

export const instanceDailyLimits = (s: InstanceSettingsRecord): AgentDailyLimits => ({
  drafts: s.agentDailyDrafts,
  reviews: s.agentDailyReviews,
  publishes: s.agentDailyPublishes,
  uploads: s.agentDailyUploads,
  imports: s.agentDailyImports,
});

/** Effective limits of a blog: its stricter values, capped by the instance values. */
export const blogDailyLimits = (
  instance: AgentDailyLimits,
  policy: Pick<
    AgentPolicyRecord,
    'dailyLimit' | 'dailyDraftLimit' | 'dailyReviewLimit' | 'dailyUploadLimit' | 'dailyImportLimit'
  >,
): AgentDailyLimits => ({
  drafts: effectiveLimit(instance.drafts, policy.dailyDraftLimit),
  reviews: effectiveLimit(instance.reviews, policy.dailyReviewLimit),
  publishes: effectiveLimit(instance.publishes, policy.dailyLimit),
  uploads: effectiveLimit(instance.uploads, policy.dailyUploadLimit),
  imports: effectiveLimit(instance.imports, policy.dailyImportLimit),
});

interface Tally {
  used: AgentDailyLimits;
  byClient: Record<string, AgentDailyLimits>;
  oldest: Record<AgentQuotaKind, Date | null>;
}

function tally(rows: AgentUsageRow[]): Tally {
  const result: Tally = {
    used: zero(),
    byClient: {},
    oldest: { drafts: null, reviews: null, publishes: null, uploads: null, imports: null },
  };
  for (const row of rows) {
    const kind = kindOfAuditAction(row.action);
    if (!kind) continue;
    result.used[kind] += row.amount;
    const client = (result.byClient[row.agentClientId] ??= zero());
    client[kind] += row.amount;
    const oldest = result.oldest[kind];
    if (!oldest || row.oldest < oldest) result.oldest[kind] = row.oldest;
  }
  return result;
}

/**
 * Daily quotas for agent operations (design §5.1). MCP tools call check() before an operation
 * that creates something; humans (session principals) are never limited.
 */
export class AgentQuotaService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  async instanceLimits(): Promise<AgentDailyLimits> {
    return instanceDailyLimits(await this.#ctx.repo.getInstanceSettings());
  }

  async blogLimits(blogId: Id): Promise<AgentDailyLimits> {
    const [instance, stored] = await Promise.all([
      this.instanceLimits(),
      this.#ctx.repo.getAgentPolicy(blogId),
    ]);
    return blogDailyLimits(instance, stored ?? DEFAULT_AGENT_POLICY);
  }

  #since(): Date {
    return new Date(this.#ctx.clock.now().getTime() - AGENT_QUOTA_WINDOW_MS);
  }

  async #tally(
    query: { userId?: Id; blogId?: Id },
    kinds: readonly AgentQuotaKind[] = AGENT_QUOTA_KINDS,
  ): Promise<Tally> {
    const actions = kinds.flatMap((k) => AGENT_QUOTA_ACTIONS_BY_KIND[k]);
    return tally(await this.#ctx.repo.agentUsage({ ...query, actions, since: this.#since() }));
  }

  /** Usage of one blog in the window (all users' agents). */
  async blogUsage(blogId: Id): Promise<AgentDailyLimits> {
    return (await this.#tally({ blogId })).used;
  }

  /** The signed-in user's own agent usage, for the connected-agents page. */
  async usage(principal: Principal): Promise<AgentUsageView> {
    const [limits, counted] = await Promise.all([
      this.instanceLimits(),
      this.#tally({ userId: principal.userId }),
    ]);
    const nextReleaseAt = { ...counted.oldest };
    for (const kind of AGENT_QUOTA_KINDS) {
      const oldest = counted.oldest[kind];
      nextReleaseAt[kind] = oldest ? new Date(oldest.getTime() + AGENT_QUOTA_WINDOW_MS) : null;
    }
    return {
      windowHours: AGENT_QUOTA_WINDOW_MS / 3_600_000,
      limits,
      used: counted.used,
      byClient: counted.byClient,
      nextReleaseAt,
    };
  }

  /**
   * Throws RateLimitError when `amount` more operations of `kind` would exceed the user's
   * limit or the blog's stricter one. A no-op for humans. The count is taken before the
   * operation, so two concurrent calls can both pass (the per-minute write limit bounds that).
   */
  async check(
    principal: Principal,
    kind: AgentQuotaKind,
    blogId: Id | null,
    amount = 1,
    context: { tool?: string } = {},
  ): Promise<void> {
    if (principal.via !== 'agent') return;
    const instance = await this.instanceLimits();
    const scopes: Array<{
      scope: 'user' | 'blog';
      max: number;
      query: { userId?: Id; blogId?: Id };
    }> = [{ scope: 'user', max: instance[kind], query: { userId: principal.userId } }];
    // Agent publishes per blog are the agent policy's dailyLimit, checked by the publish itself.
    if (blogId && kind !== 'publishes') {
      const limits = await this.blogLimits(blogId);
      scopes.push({ scope: 'blog', max: limits[kind], query: { blogId } });
    }
    for (const { scope, max, query } of scopes) {
      if (max === 0) {
        await this.#fail(principal, blogId, context, {
          limit: 'daily',
          kind,
          scope,
          ...(blogId && scope === 'blog' && { blog_id: blogId }),
          max,
          used: 0,
          window_seconds: AGENT_QUOTA_WINDOW_MS / 1000,
          retry_after: null,
        });
      }
      const counted = await this.#tally(query, [kind]);
      const used = counted.used[kind];
      if (used + amount <= max) continue;
      const oldest = counted.oldest[kind];
      const now = this.#ctx.clock.now().getTime();
      await this.#fail(principal, blogId, context, {
        limit: 'daily',
        kind,
        scope,
        ...(blogId && scope === 'blog' && { blog_id: blogId }),
        max,
        used,
        window_seconds: AGENT_QUOTA_WINDOW_MS / 1000,
        // A request larger than the whole limit never fits; otherwise wait for the oldest one.
        retry_after:
          amount > max
            ? null
            : oldest
              ? Math.max(1, Math.ceil((oldest.getTime() + AGENT_QUOTA_WINDOW_MS - now) / 1000))
              : AGENT_QUOTA_WINDOW_MS / 1000,
      });
    }
  }

  async #fail(
    principal: Principal,
    blogId: Id | null,
    context: { tool?: string },
    details: RateLimitDetails,
  ): Promise<never> {
    await this.recordExceeded(principal, blogId, details, context);
    throw new RateLimitError(details);
  }

  /**
   * Audit trail of a refused agent operation (burst or daily). At most one row per connection,
   * limit, kind and scope every few minutes when KV is available, so a looping agent cannot
   * flood the log. Never throws.
   */
  async recordExceeded(
    principal: Principal,
    blogId: Id | null,
    details: RateLimitDetails,
    context: { tool?: string } = {},
  ): Promise<void> {
    if (principal.via !== 'agent') return;
    try {
      const { kv } = this.#ctx;
      if (kv) {
        const key = `agent-rate-audit:${principal.userId}:${principal.agentClientId}:${details.limit}:${details.kind ?? ''}:${details.scope}`;
        if (await kv.get(key)) return;
        await kv.put(key, '1', { expirationTtl: AUDIT_DEDUPE_SECONDS });
      }
      await audit(this.#ctx, principal, {
        blogId,
        action: RATE_LIMITED_ACTION,
        targetType: 'agent',
        targetId: principal.agentClientId,
        metadata: { ...details, ...(context.tool && { tool: context.tool }) },
      });
    } catch (error) {
      console.error('recording an agent rate limit failed', error);
    }
  }
}
