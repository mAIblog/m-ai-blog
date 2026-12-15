const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Whether the configured public URL is a real deployment (anything but a loopback / *.localhost
 * origin). Such instances must not let an arbitrary first sign-up become the admin.
 */
export function isPublicDeployment(url: string | undefined): boolean {
  // Fail closed: a missing or unreadable URL is treated as public.
  if (!url) return true;
  try {
    const { hostname } = new URL(url);
    return !(
      LOCAL_HOSTNAMES.has(hostname) ||
      hostname.endsWith('.localhost') ||
      hostname.startsWith('127.')
    );
  } catch {
    return true;
  }
}
