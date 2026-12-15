// Matching remote actors against block rules (design §7.6). Host names and actor URIs are
// normalized the way the URL parser does it, so ports, letter case, a trailing dot or the IDN
// spelling cannot be used to slip past a block.

export type BlockKind = 'domain' | 'actor';

export interface BlockRule {
  kind: BlockKind;
  /** domain: a normalized host name; actor: a normalized actor URI (see normalizeActorUri). */
  value: string;
}

/** Host name as the URL parser normalizes it (lower case, punycode), without the root dot. */
export const hostnameOf = (url: URL): string => url.hostname.replace(/\.+$/, '');

const MAX_DOMAIN_LENGTH = 253;

/**
 * `example.com`, `*.example.com`, `https://example.com/anything` or `EXAMPLE.com:443` all
 * become `example.com`. null for anything that is not a host name (IP literals included:
 * blocking by address is not what a domain block means).
 */
export function normalizeDomain(input: string): string | null {
  let value = input.trim();
  if (!value) return null;
  if (!value.includes('://')) value = `https://${value.replace(/^(\*?\.)+/, '')}`;
  let host: string;
  try {
    host = hostnameOf(new URL(value));
  } catch {
    return null;
  }
  if (!host || host.length > MAX_DOMAIN_LENGTH) return null;
  if (host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)) return null;
  // A single label (`localhost`, `com`) would match far more than one server.
  if (!host.includes('.')) return null;
  return host;
}

/** An http(s) actor URI without fragment; host normalized, default port dropped. */
export function normalizeActorUri(input: string | URL): string | null {
  let url: URL;
  try {
    url = typeof input === 'string' ? new URL(input.trim()) : new URL(input.href);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  url.hash = '';
  url.hostname = hostnameOf(url);
  return url.href;
}

/** Scheme, port and letter case of the host do not distinguish one account from another. */
const actorKey = (url: URL): string => `${hostnameOf(url)}${url.pathname}${url.search}`;

/** The host is the domain or one of its subdomains. */
export function hostMatchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** Whether an actor (or an object of that actor's server) falls under one of the rules. */
export function matchesBlockRules(uri: string | URL, rules: readonly BlockRule[]): boolean {
  if (rules.length === 0) return false;
  let url: URL;
  try {
    url = typeof uri === 'string' ? new URL(uri) : uri;
  } catch {
    return false;
  }
  const host = hostnameOf(url);
  const key = actorKey(url);
  return rules.some((rule) => {
    if (rule.kind === 'domain') return hostMatchesDomain(host, rule.value);
    try {
      return actorKey(new URL(rule.value)) === key;
    } catch {
      return false;
    }
  });
}
