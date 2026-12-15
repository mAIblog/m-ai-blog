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
import type {
  AgentPolicyRecord,
  AgentUsageRow,
  AuditEntry,
  InstanceSettingsRecord,
} from '../repository.ts';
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

/** Suffix a released reservation's action gets: kept as an audit trail, no longer counted. */
export const QUOTA_RELEASED_SUFFIX = '.aborted';

/** An agent operation's audit row (actor fields come from the principal). */
export type QuotaAuditEntry = Omit<AuditEntry, 'actorUserId' | 'agentClientId'> & {
  blogId: Id;
  /** Only for rows not written by a user (a delegated request): null. */
  actorUserId?: Id | null;
};

/** What only the finished operation knows (the created post, the revision...). */
export type QuotaAuditPatch = Pick<
  AuditEntry,
  'actorUri' | 'grantId' | 'targetType' | 'targetId' | 'revisionId' | 'revisionHash' | 'metadata'
>;

/**
 * A daily-quota slot an operation holds while it runs (see AgentQuotaService.reserve). For an
 * agent it is the operation's own audit row, already counted; for anyone else nothing is held
 * and commit() just writes the audit row.
 */
export interface QuotaReservation {
  /** Runs the operation; when it throws, the slot is released and the error rethrown. */
  guard<T>(operation: () => Promise<T>): Promise<T>;
  /** The operation succeeded: completes (or, for humans, writes) its audit row. */
  commit(patch?: QuotaAuditPatch): Promise<void>;
  /** The operation failed: the row stays as `<action>.aborted` and no longer counts. */
  release(): Promise<void>;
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

interface QuotaScope {
  scope: 'user' | 'blog';
  max: number;
  query: { userId?: Id; blogId?: Id };
}

/**
 * Daily quotas for agent operations (design §5.1). The services that create something
 * (PostService.createDraft / requestReview / agentPublish / agentDeliverNow, AssetService
 * uploads, the Zenn import) reserve() their slot before acting, so every caller (built-in and
 * plugin MCP tools, the HTTP API) is counted exactly once. check() is only a read-only early
 * answer. Humans (session principals) and a background batch acting for an agent are never
 * limited.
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

  /** Whether `principal` is limited: agents, except a background batch working for one. */
  #counted(principal: Principal | null): principal is Extract<Principal, { via: 'agent' }> {
    return principal?.via === 'agent' && !principal.batch;
  }

  /**
   * The limits an operation must fit: the user's (instance value) and the blog's stricter one.
   * Agent publishes per blog use the agent policy's dailyLimit, which the caller passes.
   */
  async #scopes(
    userId: Id,
    kind: AgentQuotaKind,
    blogId: Id | null,
    blogMax?: number,
  ): Promise<QuotaScope[]> {
    const instance = await this.instanceLimits();
    const scopes: QuotaScope[] = [{ scope: 'user', max: instance[kind], query: { userId } }];
    if (blogId) {
      const max = blogMax ?? (kind === 'publishes' ? null : (await this.blogLimits(blogId))[kind]);
      if (max !== null) scopes.push({ scope: 'blog', max, query: { blogId } });
    }
    return scopes;
  }

  /** Details of the first scope that cannot take `amount` more (null: all fit). */
  async #exceeded(
    scopes: QuotaScope[],
    kind: AgentQuotaKind,
    blogId: Id | null,
    amount: number,
  ): Promise<RateLimitDetails | null> {
    for (const { scope, max, query } of scopes) {
      const base = {
        limit: 'daily' as const,
        kind,
        scope,
        ...(blogId && scope === 'blog' && { blog_id: blogId }),
        max,
        window_seconds: AGENT_QUOTA_WINDOW_MS / 1000,
      };
      if (max === 0) return { ...base, used: 0, retry_after: null };
      const counted = await this.#tally(query, [kind]);
      const used = counted.used[kind];
      if (used + amount <= max) continue;
      const oldest = counted.oldest[kind];
      const now = this.#ctx.clock.now().getTime();
      return {
        ...base,
        used,
        // A request larger than the whole limit never fits; otherwise wait for the oldest one.
        retry_after:
          amount > max
            ? null
            : oldest
              ? Math.max(1, Math.ceil((oldest.getTime() + AGENT_QUOTA_WINDOW_MS - now) / 1000))
              : AGENT_QUOTA_WINDOW_MS / 1000,
      };
    }
    return null;
  }

  /**
   * Read-only early answer: throws RateLimitError when `amount` more operations of `kind`
   * would exceed the user's limit or the blog's stricter one. A no-op for humans. It does not
   * hold anything; the operation's own reserve() is the authoritative check.
   */
  async check(
    principal: Principal,
    kind: AgentQuotaKind,
    blogId: Id | null,
    amount = 1,
    context: { tool?: string } = {},
  ): Promise<void> {
    if (!this.#counted(principal)) return;
    const scopes = await this.#scopes(principal.userId, kind, blogId);
    const details = await this.#exceeded(scopes, kind, blogId, amount);
    if (details) await this.#fail(principal, blogId, context, details);
  }

  /**
   * Atomically takes `amount` (default 1) of the daily quota of `kind` for an agent operation
   * by inserting the operation's audit row `entry` only while it fits every limit (one
   * conditional INSERT in D1, so concurrent calls cannot overshoot). Throws RateLimitError
   * when it does not fit. The caller runs the operation inside guard() (a failure releases the
   * slot) and then commit()s the rest of the audit row. Humans and background batches are not
   * limited: their reservation holds nothing and commit() writes the audit row.
   */
  async reserve(
    principal: Principal | null,
    kind: AgentQuotaKind,
    entry: QuotaAuditEntry,
    options: {
      amount?: number;
      /** The blog's limit when it is not the kind's blog override (agent publish policy). */
      blogMax?: number;
      /** Extra error details when the blog's limit is the one reached. */
      blogExtra?: Record<string, unknown>;
      tool?: string;
    } = {},
  ): Promise<QuotaReservation> {
    const amount = options.amount ?? 1;
    if (!this.#counted(principal)) {
      const self: QuotaReservation = {
        guard: (operation) => operation(),
        commit: (patch = {}) =>
          audit(this.#ctx, principal, {
            ...entry,
            ...withoutUndefined(patch),
            metadata: mergeMetadata(entry.metadata, patch.metadata),
          }),
        release: async () => {},
      };
      return self;
    }
    const { repo } = this.#ctx;
    const scopes = await this.#scopes(principal.userId, kind, entry.blogId, options.blogMax);
    const user = scopes.find((s) => s.scope === 'user');
    const blog = scopes.find((s) => s.scope === 'blog');
    const context = { ...(options.tool && { tool: options.tool }) };
    const refuse = async (): Promise<never> => {
      const details = (await this.#exceeded(scopes, kind, entry.blogId, amount)) ?? {
        // Counted again after the refused insert, a concurrent release can make it fit: report
        // the limit as full rather than nothing.
        limit: 'daily' as const,
        kind,
        scope: 'user' as const,
        max: user?.max ?? 0,
        used: user?.max ?? 0,
        window_seconds: AGENT_QUOTA_WINDOW_MS / 1000,
        retry_after: 60,
      };
      return this.#fail(
        principal,
        entry.blogId,
        context,
        details,
        details.scope === 'blog' ? options.blogExtra : undefined,
      );
    };
    if (amount > 0 && scopes.some((s) => s.max === 0)) await refuse();
    const id = await repo.reserveAgentQuota({
      entry: {
        ...entry,
        actorUserId: principal.userId,
        agentClientId: principal.agentClientId,
      },
      actions: AGENT_QUOTA_ACTIONS_BY_KIND[kind],
      since: this.#since(),
      amount,
      userMax: user?.max ?? 0,
      blogMax: blog?.max ?? null,
    });
    if (!id) return refuse();
    let settled = false;
    const release = async (): Promise<void> => {
      if (settled) return;
      settled = true;
      try {
        await repo.releaseAuditQuota(id, `${entry.action}${QUOTA_RELEASED_SUFFIX}`);
      } catch (error) {
        // The slot then stays used until it leaves the window: never more than the limit.
        console.error('releasing an agent quota reservation failed', error);
      }
    };
    return {
      async guard(operation) {
        try {
          return await operation();
        } catch (error) {
          await release();
          throw error;
        }
      },
      async commit(patch = {}) {
        settled = true;
        const set = withoutUndefined(patch);
        if (Object.keys(set).length === 0) return;
        await repo.completeAuditReservation(id, {
          ...set,
          ...(patch.metadata !== undefined && {
            metadata: mergeMetadata(entry.metadata, patch.metadata),
          }),
        });
      },
      release,
    };
  }

  async #fail(
    principal: Principal,
    blogId: Id | null,
    context: { tool?: string },
    details: RateLimitDetails,
    extra?: Record<string, unknown>,
  ): Promise<never> {
    await this.recordExceeded(principal, blogId, details, context);
    throw new RateLimitError(details, extra);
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

const withoutUndefined = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;

const mergeMetadata = (
  reserved: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null => (reserved || patch ? { ...reserved, ...patch } : null);
