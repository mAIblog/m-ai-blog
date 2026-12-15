import type { Context } from '@fedify/fedify';
import { getActorTypeName, type Actor, type Recipient } from '@fedify/vocab';
import { matchesBlockRules, type BlockRule, type RemoteActorRecord } from '@m-ai-blog/core';
import { repoOf, type ApData } from './types.ts';

const NODEINFO_TTL_MS = 24 * 60 * 60 * 1000;

/** Hostname as the URL parser normalizes it (lower case, punycode), without the root dot. */
const hostnameOf = (url: URL): string => url.hostname.replace(/\.+$/, '');

/** Scheme, port and letter case of the host do not distinguish one account from another. */
const actorKey = (url: URL): string => `${hostnameOf(url)}${url.pathname}${url.search}`;

type BlockEntry = { host: string } | { actor: string };

/** A block list line: a host name (`example.com`, IDN allowed) or a full actor URI. */
export function parseBlockEntry(entry: string): BlockEntry | null {
  const value = entry.trim();
  if (!value) return null;
  try {
    if (value.includes('://')) return { actor: actorKey(new URL(value)) };
    // Parsing as a URL applies the same normalization the actor URI went through,
    // and drops a port or path someone may have pasted along.
    const host = hostnameOf(new URL(`https://${value.replace(/^(\*?\.)+/, '')}`));
    return host ? { host } : null;
  } catch {
    return null;
  }
}

/** host or actor URI against a block list (hosts match their subdomains too). */
export function matchesBlockList(actorUri: URL, list: readonly string[]): boolean {
  const host = hostnameOf(actorUri);
  const actor = actorKey(actorUri);
  return list.some((line) => {
    const entry = parseBlockEntry(line);
    if (!entry) return false;
    if ('actor' in entry) return entry.actor === actor;
    return host === entry.host || host.endsWith(`.${entry.host}`);
  });
}

/**
 * Servers the instance suspended (design §7.6): the plugin's own list of hosts plus the domain
 * blocks the admin set in /admin. Nothing is accepted from them and nothing is sent to them.
 */
export async function instanceBlocker(data: ApData): Promise<(uri: URL) => boolean> {
  const [settings, domains] = await Promise.all([
    data.plugin.settings(),
    repoOf(data).listDomainBlocks(),
  ]);
  const rules: BlockRule[] = domains.map((d) => ({ kind: 'domain', value: d.domain }));
  return (uri) => matchesBlockList(uri, settings.blockedHosts) || matchesBlockRules(uri, rules);
}

export async function isInstanceBlocked(data: ApData, uri: URL): Promise<boolean> {
  return (await instanceBlocker(data))(uri);
}

/**
 * What one local actor refuses: the blog's block list and, for a user's own blog, the blocks
 * the user set (accounts and servers).
 */
export async function localBlocker(
  data: ApData,
  localActorId: string,
): Promise<(uri: URL) => boolean> {
  const repo = repoOf(data);
  const [blog, actor] = await Promise.all([
    data.store.getBlogSettings(localActorId),
    repo.getActor(localActorId),
  ]);
  const own: BlockRule[] =
    actor?.kind === 'user' && actor.userId
      ? (await repo.listUserBlocks(actor.userId)).map((b) => ({ kind: b.kind, value: b.value }))
      : [];
  return (uri) => matchesBlockList(uri, blog.blocked) || matchesBlockRules(uri, own);
}

/** Instance-wide blocks plus, when given, the blocks of the local actor. */
export async function isBlocked(
  data: ApData,
  actorUri: URL,
  localActorId?: string,
): Promise<boolean> {
  if (await isInstanceBlocked(data, actorUri)) return true;
  if (!localActorId) return false;
  return (await localBlocker(data, localActorId))(actorUri);
}

/** keyId / keyid of a draft-cavage `Signature` or an RFC 9421 `Signature-Input` header. */
export function signatureKeyIds(headers: Headers): string[] {
  const ids: string[] = [];
  for (const name of ['signature', 'signature-input']) {
    const value = headers.get(name);
    if (!value) continue;
    for (const match of value.matchAll(/keyid="([^"]*)"/gi)) if (match[1]) ids.push(match[1]);
  }
  return ids;
}

/** The most of a request body read before Fedify; an activity is far smaller. */
export const MAX_PEEK_BYTES = 1024 * 1024;

/**
 * The body of a POST, read from a clone without holding more than `limit` bytes: null when
 * the declared length is malformed or over the limit, or when the stream (with or without a
 * declared length) runs past the limit (the reading stops there). Fedify still gets the
 * whole body.
 */
export async function peekBody(request: Request, limit = MAX_PEEK_BYTES): Promise<string | null> {
  const declared = request.headers.get('content-length')?.trim();
  if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
    return null;
  }
  const stream = request.clone().body;
  if (!stream) return null;
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      // Not awaited: cancelling one side of a cloned body settles only once the other side
      // (the request Fedify reads) is cancelled or read too.
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * The `actor` an activity claims (string, object or first of a list), read before Fedify.
 * Null when the body cannot be peeked: the keyId check and the inbox listeners still apply.
 */
export async function claimedActor(request: Request): Promise<string | null> {
  if (request.method !== 'POST') return null;
  try {
    const text = await peekBody(request);
    if (text === null) return null;
    const body = JSON.parse(text) as { actor?: unknown };
    const actor = Array.isArray(body.actor) ? body.actor[0] : body.actor;
    if (typeof actor === 'string') return actor;
    if (actor && typeof actor === 'object' && typeof (actor as { id?: unknown }).id === 'string') {
      return (actor as { id: string }).id;
    }
  } catch {
    // not JSON: Fedify answers it
  }
  return null;
}

/**
 * Early refusal (before Fedify verifies anything, so no key of a suspended server is fetched
 * and nothing is queued): a request signed with a key of a suspended server, or an activity
 * whose actor lives on one.
 */
export async function blockedRequest(data: ApData, request: Request): Promise<boolean> {
  const keyIds = signatureKeyIds(request.headers);
  const actor = await claimedActor(request);
  const claimed = [...keyIds, ...(actor ? [actor] : [])];
  if (claimed.length === 0) return false;
  const blocked = await instanceBlocker(data);
  return claimed.some((value) => {
    try {
      return blocked(new URL(value));
    } catch {
      return false;
    }
  });
}

export const recipientOf = (actor: {
  uri: string;
  inboxUrl: string | null;
  sharedInboxUrl: string | null;
}): Recipient => ({
  id: new URL(actor.uri),
  inboxId: actor.inboxUrl ? new URL(actor.inboxUrl) : null,
  endpoints: actor.sharedInboxUrl ? { sharedInbox: new URL(actor.sharedInboxUrl) } : null,
});

/**
 * Fedify's NodeInfo client only talks to public addresses. With the development flag on,
 * a peer on localhost / a private network is asked directly.
 */
async function privateSoftwareName(origin: string): Promise<string | null> {
  const headers = { Accept: 'application/json' };
  const discovery = await fetch(new URL('/.well-known/nodeinfo', origin), { headers });
  if (!discovery.ok) return null;
  const { links } = (await discovery.json()) as { links?: Array<{ rel?: string; href?: string }> };
  const href = links?.find((link) => link.rel?.includes('nodeinfo.diaspora.software'))?.href;
  if (!href || new URL(href).origin !== new URL(origin).origin) return null;
  const response = await fetch(href, { headers });
  if (!response.ok) return null;
  const info = (await response.json()) as { software?: { name?: unknown } };
  return typeof info.software?.name === 'string' ? info.software.name.toLowerCase() : null;
}

async function softwareNameOf(c: Context<ApData>, origin: string): Promise<string | null> {
  try {
    const info = await c.lookupNodeInfo(origin, { parse: 'best-effort' });
    if (info) return info.software.name.toLowerCase();
    return c.data.allowPrivateAddress ? await privateSoftwareName(origin) : null;
  } catch (error) {
    console.warn('nodeinfo lookup failed', origin, error);
    return null;
  }
}

/** The actor's page for humans: an http(s) `url`, when it names one. */
function profileUrlOf(actor: Actor): string | null {
  const link = actor.url instanceof URL ? actor.url : (actor.url?.href ?? null);
  return link && /^https?:$/.test(link.protocol) ? link.href : null;
}

/** Stores (or refreshes) a remote actor; NodeInfo tells whether its server runs the same software. */
export async function saveRemoteActor(
  c: Context<ApData>,
  actor: Actor,
): Promise<RemoteActorRecord> {
  if (!actor.id) throw new Error('remote actor without id');
  const repo = repoOf(c.data);
  const existing = await repo.findRemoteActorByUri(actor.id.href);
  const now = Date.now();
  const fresh =
    existing?.softwareName && existing.fetchedAt
      ? now - existing.fetchedAt.getTime() < NODEINFO_TTL_MS
      : false;
  const softwareName = fresh
    ? (existing?.softwareName ?? null)
    : await softwareNameOf(c, actor.id.origin);
  return repo.upsertRemoteActor({
    uri: actor.id.href,
    handle: actor.preferredUsername?.toString() ?? null,
    host: actor.id.host,
    type: getActorTypeName(actor),
    displayName: actor.name?.toString() ?? null,
    url: profileUrlOf(actor),
    inboxUrl: actor.inboxId?.href ?? null,
    sharedInboxUrl: actor.endpoints?.sharedInbox?.href ?? null,
    softwareName,
    fetchedAt: new Date(now),
  });
}
