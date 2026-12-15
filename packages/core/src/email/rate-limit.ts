import type { Clock, KeyValueStore } from '../ports.ts';
import { EmailRateLimitError, type EmailPort, type OutgoingEmail } from './port.ts';

export interface EmailRateLimit {
  /** Minimum seconds between two messages to the same address (KV TTLs start at 60). */
  intervalSeconds: number;
  /** Messages per address per UTC day. */
  perDay: number;
}

export const DEFAULT_EMAIL_RATE_LIMIT: EmailRateLimit = { intervalSeconds: 60, perDay: 10 };

const KEY_PREFIX = 'email-rate:';

const sha256Hex = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

/**
 * Wraps an EmailPort so that one address gets at most one message per interval and
 * `perDay` messages per UTC day. Counters live in KV (keyed by a hash of the address, so no
 * address is stored); KV is eventually consistent, so this is a brake against abuse (reset /
 * verification spam), not an exact quota. Throws EmailRateLimitError when over the limit.
 */
export function rateLimitedEmail(
  inner: EmailPort,
  kv: KeyValueStore,
  clock: Clock,
  limit: EmailRateLimit = DEFAULT_EMAIL_RATE_LIMIT,
): EmailPort {
  return {
    delivers: inner.delivers,
    async send(message: OutgoingEmail) {
      const address = await sha256Hex(message.to.trim().toLowerCase());
      const now = clock.now();
      const day = now.toISOString().slice(0, 10);
      const recentKey = `${KEY_PREFIX}recent:${address}`;
      const dayKey = `${KEY_PREFIX}day:${day}:${address}`;
      const [recent, sentToday] = await Promise.all([kv.get(recentKey), kv.get(dayKey)]);
      if (recent && now.getTime() - Number(recent) < limit.intervalSeconds * 1000) {
        throw new EmailRateLimitError('minute');
      }
      const count = Number(sentToday ?? '0') || 0;
      if (count >= limit.perDay) throw new EmailRateLimitError('day');
      // Count before sending: a failed send still used up the slot, which errs on the safe side.
      await Promise.all([
        kv.put(recentKey, String(now.getTime()), {
          expirationTtl: Math.max(60, limit.intervalSeconds),
        }),
        kv.put(dayKey, String(count + 1), { expirationTtl: 48 * 60 * 60 }),
      ]);
      await inner.send(message);
    },
  };
}
