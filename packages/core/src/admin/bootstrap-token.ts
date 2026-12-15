/** Cookie that carries the bootstrap token from the sign-up page into the auth endpoints. */
export const BOOTSTRAP_COOKIE = 'mab_bootstrap';

/**
 * How the first account (the instance admin) may be created:
 * - 'done': the instance already has its admin; the token no longer matters.
 * - 'open': no token configured on a local origin; the first sign-up becomes the admin.
 * - 'token': only a sign-up presenting BOOTSTRAP_TOKEN becomes the admin; every other sign-up is refused.
 * - 'locked': a public deployment without BOOTSTRAP_TOKEN; nobody can sign up until it is set.
 */
export type BootstrapState = 'done' | 'open' | 'token' | 'locked';

const sha256 = async (value: string): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));

/**
 * Constant-time check of a presented bootstrap token. Both sides are hashed first, so the
 * comparison takes the same time whatever the lengths and wherever the strings differ.
 */
export async function bootstrapTokenMatches(
  presented: string | null | undefined,
  expected: string | null | undefined,
): Promise<boolean> {
  if (!expected || !presented) return false;
  const [a, b] = await Promise.all([sha256(presented), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}
