import { isPublicDeployment } from './deployment.ts';
import type { ServerEnv } from './env.ts';
import { addressRateLimitKey } from './routes/contact.ts';

/** Searches per IP address (IPv6 per /64). Keep in sync with SEARCH_LIMITER in wrangler.jsonc. */
export const SEARCH_BURST_LIMIT = { limit: 20, period: 60 } as const;

let warnedNoLimiter = false;

/**
 * Takes one search from the visitor's address against SEARCH_LIMITER. True when the search may
 * run. Without the binding every search is allowed (a public deployment logs a warning once).
 */
export async function allowSearch(
  env: Pick<ServerEnv, 'SEARCH_LIMITER' | 'BETTER_AUTH_URL'>,
  ip: string | null,
): Promise<boolean> {
  const limiter = env.SEARCH_LIMITER;
  if (!limiter) {
    if (!warnedNoLimiter && isPublicDeployment(env.BETTER_AUTH_URL)) {
      warnedNoLimiter = true;
      console.warn('SEARCH_LIMITER is not bound: site search has no per-address limit');
    }
    return true;
  }
  const { success } = await limiter.limit({ key: addressRateLimitKey('search', ip) });
  return success;
}
