import type { Clock, KeyValueStore, RateLimitDetails } from '@m-ai-blog/core';

/**
 * Per-connection burst limits of the MCP endpoint (design §5.1). A connection is one OAuth
 * grant's user + agent client. `calls` counts every tool call (and every other MCP request),
 * `writes` only tools that are not read-only.
 */
export type BurstBucket = 'calls' | 'writes';

/**
 * Keep these in sync with the "ratelimits" bindings in wrangler.jsonc: the binding enforces its
 * own configured value, these are what agents are told and what the KV fallback enforces.
 */
export const MCP_BURST_LIMITS: Record<BurstBucket, { limit: number; periodSeconds: 10 | 60 }> = {
  calls: { limit: 60, periodSeconds: 60 },
  writes: { limit: 10, periodSeconds: 60 },
};

export type BurstOutcome = { ok: true } | { ok: false; details: RateLimitDetails };

export interface BurstLimiter {
  take(
    bucket: BurstBucket,
    connection: { userId: string; clientId: string },
  ): Promise<BurstOutcome>;
}

/** What a Workers Rate Limiting binding offers. */
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface BurstLimiterEnv {
  MCP_CALL_LIMITER?: RateLimitBinding;
  MCP_WRITE_LIMITER?: RateLimitBinding;
}

const KV_PREFIX = 'mcp-rate:';

const sha256Hex = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

const exceeded = (bucket: BurstBucket, retryAfter: number): BurstOutcome => ({
  ok: false,
  details: {
    limit: bucket === 'calls' ? 'burst_calls' : 'burst_writes',
    scope: 'connection',
    max: MCP_BURST_LIMITS[bucket].limit,
    window_seconds: MCP_BURST_LIMITS[bucket].periodSeconds,
    retry_after: Math.max(1, retryAfter),
  },
});

let warnedUnlimited = false;

/**
 * The Rate Limiting binding when configured (counted per Cloudflare location, eventually
 * consistent: a brake, not an exact count); otherwise a fixed window in KV (also eventually
 * consistent across locations); with neither, the bucket is not limited (local development).
 * A public deployment in that state logs a warning (once per isolate) but keeps serving: the
 * daily quotas, which the services enforce atomically in D1, still bound what agents create.
 */
export function createBurstLimiter(
  env: BurstLimiterEnv,
  fallback: { kv: KeyValueStore | null; clock: Clock; publicDeployment?: boolean },
): BurstLimiter {
  const bindings: Record<BurstBucket, RateLimitBinding | undefined> = {
    calls: env.MCP_CALL_LIMITER,
    writes: env.MCP_WRITE_LIMITER,
  };
  const unlimited = (Object.keys(bindings) as BurstBucket[]).filter(
    (bucket) => !bindings[bucket] && !fallback.kv,
  );
  if (unlimited.length > 0 && fallback.publicDeployment && !warnedUnlimited) {
    warnedUnlimited = true;
    console.warn(
      `MCP burst limits are off for ${unlimited.join(' and ')}: configure the MCP_CALL_LIMITER / MCP_WRITE_LIMITER rate limiting bindings (or KV). Only the daily agent quotas apply.`,
    );
  }
  return {
    async take(bucket, connection) {
      const key = await sha256Hex(`${connection.userId}\n${connection.clientId}`);
      const { limit, periodSeconds } = MCP_BURST_LIMITS[bucket];
      const binding = bindings[bucket];
      if (binding) {
        const { success } = await binding.limit({ key });
        // The binding does not say when its window resets; one period is a safe upper bound.
        return success ? { ok: true } : exceeded(bucket, periodSeconds);
      }
      const { kv, clock } = fallback;
      if (!kv) return { ok: true };
      const now = clock.now().getTime();
      const periodMs = periodSeconds * 1000;
      const windowStart = Math.floor(now / periodMs) * periodMs;
      const kvKey = `${KV_PREFIX}${bucket}:${key}:${windowStart}`;
      const used = Number(await kv.get(kvKey)) || 0;
      if (used >= limit) {
        return exceeded(bucket, Math.ceil((windowStart + periodMs - now) / 1000));
      }
      // KV TTLs start at 60 seconds; the window start in the key retires old counters anyway.
      await kv.put(kvKey, String(used + 1), { expirationTtl: Math.max(60, periodSeconds * 2) });
      return { ok: true };
    },
  };
}
