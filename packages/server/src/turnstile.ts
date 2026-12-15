export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Turnstile tokens are at most this long. */
export const MAX_TURNSTILE_TOKEN_LENGTH = 2048;

/** Action name the contact form widget renders with. */
export const CONTACT_TURNSTILE_ACTION = 'contact';

/**
 * Cloudflare's documented test secret keys (always pass / always fail / token already spent).
 * Their answers carry hostname "example.com" and no action, so those checks are skipped for them.
 */
const TEST_SECRETS = new Set([
  '1x0000000000000000000000000000000AA',
  '2x0000000000000000000000000000000AA',
  '3x0000000000000000000000000000000AA',
]);

export type TurnstileOutcome = { ok: true } | { ok: false; reason: string };

interface SiteverifyResponse {
  success?: boolean;
  'error-codes'?: string[];
  hostname?: string;
  action?: string;
}

export interface VerifyTurnstileInput {
  secret: string;
  token: string;
  /** The visitor's address (CF-Connecting-IP). */
  remoteip?: string | null;
  /** Host name the widget must have run on (this instance); skipped for test keys. */
  expectedHostname?: string | null;
  /** Action the widget was rendered with; skipped for test keys. */
  expectedAction?: string | null;
  fetch?: typeof fetch;
  /** Reused on the retry so Siteverify does not count the token as spent twice. */
  idempotencyKey?: string;
  timeoutMs?: number;
}

/**
 * Server-side validation of a Turnstile token (Siteverify) with the visitor's IP. A network error
 * or 5xx is retried once with the same idempotency key, which Siteverify answers like the first
 * call instead of reporting the token as a duplicate. Anything but a clear success fails.
 */
export async function verifyTurnstile(input: VerifyTurnstileInput): Promise<TurnstileOutcome> {
  const token = input.token.trim();
  if (!token || token.length > MAX_TURNSTILE_TOKEN_LENGTH) {
    return { ok: false, reason: 'invalid-input-response' };
  }
  const doFetch = input.fetch ?? fetch;
  const idempotencyKey = input.idempotencyKey ?? crypto.randomUUID();
  const body = JSON.stringify({
    secret: input.secret,
    response: token,
    ...(input.remoteip && { remoteip: input.remoteip }),
    idempotency_key: idempotencyKey,
  });
  let result: SiteverifyResponse | null = null;
  for (let attempt = 0; attempt < 2 && !result; attempt++) {
    try {
      const res = await doFetch(TURNSTILE_VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(input.timeoutMs ?? 10_000),
      });
      if (res.status >= 500) {
        await res.body?.cancel();
        continue;
      }
      result = (await res.json()) as SiteverifyResponse;
    } catch {
      // network error or timeout: retry once with the same idempotency key
    }
  }
  if (!result) return { ok: false, reason: 'siteverify-unavailable' };
  if (result.success !== true) {
    return { ok: false, reason: result['error-codes']?.join(',') || 'not-successful' };
  }
  if (!TEST_SECRETS.has(input.secret)) {
    if (input.expectedHostname && result.hostname !== input.expectedHostname) {
      return { ok: false, reason: 'hostname-mismatch' };
    }
    if (input.expectedAction && result.action && result.action !== input.expectedAction) {
      return { ok: false, reason: 'action-mismatch' };
    }
  }
  return { ok: true };
}
