import type { Context } from '@fedify/fedify';
import { getActorTypeName, type Actor, type Recipient } from '@fedify/vocab';
import type { RemoteActorRecord } from '@m-ai-blog/core';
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

/** Instance-wide block list plus, when given, the block list of the local actor. */
export async function isBlocked(
  data: ApData,
  actorUri: URL,
  localActorId?: string,
): Promise<boolean> {
  const settings = await data.plugin.settings();
  if (matchesBlockList(actorUri, settings.blockedHosts)) return true;
  if (!localActorId) return false;
  const blog = await data.store.getBlogSettings(localActorId);
  return matchesBlockList(actorUri, blog.blocked);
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

async function softwareNameOf(c: Context<ApData>, origin: string): Promise<string | null> {
  try {
    const info = await c.lookupNodeInfo(origin, { parse: 'best-effort' });
    return info?.software.name.toLowerCase() ?? null;
  } catch {
    return null;
  }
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
    inboxUrl: actor.inboxId?.href ?? null,
    sharedInboxUrl: actor.endpoints?.sharedInbox?.href ?? null,
    softwareName,
    fetchedAt: new Date(now),
  });
}
