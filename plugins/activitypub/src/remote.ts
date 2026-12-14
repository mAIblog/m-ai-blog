import type { Context } from '@fedify/fedify';
import { getActorTypeName, type Actor, type Recipient } from '@fedify/vocab';
import type { RemoteActorRecord } from '@m-ai-blog/core';
import { repoOf, type ApData } from './types.ts';

const NODEINFO_TTL_MS = 24 * 60 * 60 * 1000;

/** host or actor URI against a block list (hosts match their subdomains too). */
export function matchesBlockList(actorUri: URL, list: readonly string[]): boolean {
  const host = actorUri.host.toLowerCase();
  return list.some((entry) => {
    const value = entry.trim().toLowerCase();
    if (!value) return false;
    if (value.includes('://')) return value === actorUri.href.toLowerCase();
    return host === value || host.endsWith(`.${value}`);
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
