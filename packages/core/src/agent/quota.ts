import { DomainError } from '../errors.ts';

/**
 * Daily quotas for what agents (MCP connections) do on a user's behalf (design §5.1). Counted
 * from the audit log over a rolling 24-hour window, per user (all agents together) and, where a
 * blog owner set a stricter value, per blog. Operations by humans in the web UI never count.
 */
export const AGENT_QUOTA_KINDS = ['drafts', 'reviews', 'publishes', 'uploads', 'imports'] as const;

export type AgentQuotaKind = (typeof AGENT_QUOTA_KINDS)[number];

export type AgentDailyLimits = Record<AgentQuotaKind, number>;

/** Instance defaults until an admin changes them in the site settings. */
export const DEFAULT_AGENT_DAILY_LIMITS: AgentDailyLimits = {
  drafts: 20,
  reviews: 30,
  publishes: 5,
  uploads: 100,
  imports: 50,
};

/** Upper bound of every daily limit (instance and blog). */
export const MAX_AGENT_DAILY_LIMIT = 10_000;

export const AGENT_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Audit actions that count towards each kind. Only rows written by an agent count, and rows of
 * a background batch the agent started (the Zenn import creating its drafts) are left out: the
 * batch itself is counted as imports. A row may carry metadata.quotaAmount (articles of an
 * import); it counts 1 otherwise.
 */
export const AGENT_QUOTA_ACTIONS_BY_KIND: Record<AgentQuotaKind, readonly string[]> = {
  drafts: ['post.create_draft'],
  reviews: ['post.request_review'],
  // shares the blog policy's count: agent publishes and expedited deliveries
  publishes: ['post.agent_publish', 'post.deliver_now'],
  uploads: ['asset.upload', 'asset.request_upload'],
  imports: ['zenn_import.run'],
};

export const kindOfAuditAction = (action: string): AgentQuotaKind | null => {
  for (const kind of AGENT_QUOTA_KINDS) {
    if (AGENT_QUOTA_ACTIONS_BY_KIND[kind].includes(action)) return kind;
  }
  return null;
};

/** Blog overrides (null: the instance value). Publishes use the agent policy's dailyLimit. */
export type AgentBlogLimitOverrides = Record<Exclude<AgentQuotaKind, 'publishes'>, number | null>;

export const NO_BLOG_LIMIT_OVERRIDES: AgentBlogLimitOverrides = {
  drafts: null,
  reviews: null,
  uploads: null,
  imports: null,
};

/** A blog can only be stricter than the instance: its value is capped by the instance value. */
export const effectiveLimit = (instance: number, blog: number | null | undefined): number =>
  blog === null || blog === undefined ? instance : Math.min(instance, blog);

export const isValidDailyLimit = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= MAX_AGENT_DAILY_LIMIT;

/** Which limit was hit, in the shape agents get back (snake_case, like the other tool output). */
export interface RateLimitDetails {
  /** burst_calls / burst_writes: per connection per minute; daily: rolling 24 hours. */
  limit: 'burst_calls' | 'burst_writes' | 'daily';
  /** daily only. */
  kind?: AgentQuotaKind;
  /** connection: this agent connection; user: all agents of the user; blog: the blog's limit. */
  scope: 'connection' | 'user' | 'blog';
  blog_id?: string;
  /** The limit value; 0 means the operation is disabled for agents. */
  max: number;
  used?: number;
  window_seconds: number;
  /** Seconds until a retry can succeed; null when the operation is disabled (max 0). */
  retry_after: number | null;
}

const KIND_TEXT: Record<AgentQuotaKind, string> = {
  drafts: 'new drafts',
  reviews: 'review requests',
  publishes: 'agent publishes (including deliver_now)',
  uploads: 'image uploads',
  imports: 'imported articles',
};

export function rateLimitMessage(details: RateLimitDetails): string {
  if (details.limit !== 'daily') {
    const what = details.limit === 'burst_calls' ? 'tool calls' : 'write tool calls';
    return `Rate limit reached: at most ${details.max} ${what} per ${details.window_seconds} seconds for this connection. Retry after ${details.retry_after ?? details.window_seconds} seconds.`;
  }
  const what = KIND_TEXT[details.kind ?? 'drafts'];
  const whose =
    details.scope === 'blog' ? 'this blog (set by the blog owner)' : 'this user (all agents)';
  if (details.max === 0) {
    return `${what[0]?.toUpperCase()}${what.slice(1)} by agents are disabled for ${whose}. Ask the user to do this in the web UI instead; do not retry.`;
  }
  if (details.retry_after === null) {
    return `This request needs more than the daily limit of ${details.max} ${what} for ${whose}. Request fewer at a time; do not retry this request.`;
  }
  const hours = Math.max(1, Math.ceil(details.retry_after / 3600));
  return `Daily limit reached: ${details.used ?? details.max}/${details.max} ${what} in the last 24 hours for ${whose}. Retry after ${details.retry_after} seconds (about ${hours} h), or ask the user to continue in the web UI. Do not retry sooner.`;
}

export class RateLimitError extends DomainError {
  readonly rateLimit: RateLimitDetails;

  constructor(details: RateLimitDetails, extra: Record<string, unknown> = {}) {
    super('rate_limited', rateLimitMessage(details), { ...extra, ...details });
    this.name = 'RateLimitError';
    this.rateLimit = details;
  }

  /** Seconds for an HTTP Retry-After header (null: retrying will not help). */
  get retryAfter(): number | null {
    return this.rateLimit.retry_after;
  }
}

export const isRateLimitError = (error: unknown): error is RateLimitError =>
  error instanceof RateLimitError;
