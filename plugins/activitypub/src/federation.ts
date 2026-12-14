import {
  exportJwk,
  generateCryptoKeyPair,
  importJwk,
  type Federatable,
  type InboxContext,
} from '@fedify/fedify';
import {
  Accept,
  Announce,
  Article,
  Create,
  Delete,
  Follow,
  isActor,
  Like,
  Note,
  Reject,
  Undo,
  Update,
  type Actor,
  type Object as ApObject,
} from '@fedify/vocab';
import { approversOf, SOFTWARE_NAME } from '@m-ai-blog/core';
import { sanitizeHtml } from '@m-ai-blog/markdown';
import { buildActor, buildArticle, buildCreate, loadPublishedPost } from './objects.ts';
import { isBlocked, saveRemoteActor } from './remote.ts';
import { PLUGIN_VERSION } from './settings.ts';
import type { KeyKind } from './store.ts';
import { repoOf, type ApData } from './types.ts';

export const FOLLOW_PATH = '/ap/follows/';
const OUTBOX_LIMIT = 50;
const MAX_CONTENT_CHARS = 200_000;

const stripTags = (html: string): string =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Follow activity ids of this instance are `<origin>/ap/follows/<follow id>`. */
export function followIdFromUri(c: { canonicalOrigin: string }, uri: URL | null): string | null {
  if (!uri || uri.origin !== c.canonicalOrigin || !uri.pathname.startsWith(FOLLOW_PATH)) {
    return null;
  }
  return uri.pathname.slice(FOLLOW_PATH.length) || null;
}

async function ensureKeys(data: ApData, actorId: string) {
  const algorithms: Array<[KeyKind, 'RSASSA-PKCS1-v1_5' | 'Ed25519']> = [
    ['rsa', 'RSASSA-PKCS1-v1_5'],
    ['ed25519', 'Ed25519'],
  ];
  let stored = await data.store.getKeys(actorId);
  const missing = algorithms.filter(([kind]) => !stored.some((k) => k.kind === kind));
  if (missing.length > 0) {
    for (const [kind, algorithm] of missing) {
      const pair = await generateCryptoKeyPair(algorithm);
      await data.store.insertKey(actorId, {
        kind,
        publicJwk: await exportJwk(pair.publicKey),
        privateJwk: await exportJwk(pair.privateKey),
      });
    }
    // Re-read: a concurrent request may have stored its pair first.
    stored = await data.store.getKeys(actorId);
  }
  return stored;
}

/**
 * An object may be stored on behalf of `actor` only when that actor is its sole author
 * and the object lives on the actor's own server. Neither check alone is enough: servers
 * host many accounts, and attributedTo is just a claim inside the payload.
 */
export function isOwnObject(object: ApObject, actor: URL): boolean {
  if (!object.id || object.id.origin !== actor.origin) return false;
  const authors = object.attributionIds;
  return authors.length > 0 && authors.every((author) => author.href === actor.href);
}

/**
 * The object of an Announce, fetched from where it lives: what the announcing actor
 * embedded is not trusted. Its author must be on the same server as the object.
 */
async function fetchAnnounced(c: InboxContext<ApData>, objectId: URL): Promise<ApObject | null> {
  let object: ApObject | null;
  try {
    object = await c.lookupObject(objectId);
  } catch {
    return null;
  }
  if (!object?.id || object.id.href !== objectId.href) return null;
  const authors = object.attributionIds;
  if (authors.length === 0 || authors.some((author) => author.origin !== objectId.origin)) {
    return null;
  }
  return object;
}

/**
 * Saves a received Article / Note for every local user who follows the sender. The caller
 * has verified the object (isOwnObject / fetchAnnounced). Stored rows belong to the sender:
 * a copy received from another actor is not overwritten.
 */
async function storeForFollowers(
  c: InboxContext<ApData>,
  senderUri: URL,
  object: ApObject,
  activityType: 'Create' | 'Update' | 'Announce',
): Promise<number> {
  if (!object.id) return 0;
  const repo = repoOf(c.data);
  const remote = await repo.findRemoteActorByUri(senderUri.href);
  if (!remote) return 0;
  const follows = await repo.listFollowsOfRemoteActor(remote.id);
  if (follows.length === 0) return 0;
  const html = (object.content?.toString() ?? '').slice(0, MAX_CONTENT_CHARS);
  const summary = object.summary ? stripTags(object.summary.toString()).slice(0, 500) : null;
  const link = object.url instanceof URL ? object.url : (object.url?.href ?? null);
  const item = {
    remoteActorId: remote.id,
    activityType,
    objectUri: object.id.href,
    url: link && /^https?:$/.test(link.protocol) ? link.href : object.id.href,
    title: object.name ? stripTags(object.name.toString()).slice(0, 300) : null,
    summary: summary || null,
    // Remote HTML is never trusted: sanitize before it is stored.
    contentHtml: html ? sanitizeHtml(html).html : null,
    publishedAt: object.published ? new Date(object.published.epochMilliseconds) : null,
  };
  for (const follow of follows) {
    await repo.upsertInboxItem({ ...item, userId: follow.followerUserId });
  }
  return follows.length;
}

async function notifyFollow(
  data: ApData,
  localActorId: string,
  follower: { handle: string | null; host: string; displayName: string | null; uri: string },
  pending: boolean,
): Promise<void> {
  try {
    const { services } = data.plugin;
    const blog = await services.context.repo.getBlogByActorId(localActorId);
    if (!blog) return;
    await services.notifications.notify({
      userIds: await approversOf(services.context.repo, blog),
      kind: 'follow',
      blogId: blog.id,
      subjectType: 'blog',
      subjectId: blog.id,
      data: {
        remote: true,
        pending,
        followerName: follower.displayName ?? follower.handle ?? follower.uri,
        followerHandle: follower.handle ? `@${follower.handle}@${follower.host}` : follower.uri,
        blogTitle: blog.title,
      },
    });
  } catch (error) {
    console.error('follow notification failed', error);
  }
}

export function acceptOf(c: { canonicalOrigin: string }, local: URL, follow: Follow): Accept {
  return new Accept({
    id: new URL(`/ap/accepts/${crypto.randomUUID()}`, c.canonicalOrigin),
    actor: local,
    object: follow,
    to: follow.actorId,
  });
}

/** Registers every dispatcher and inbox listener (on the real builder or a test federation). */
export function registerFederation(federation: Federatable<ApData>): void {
  federation
    .setActorDispatcher('/users/{identifier}', (c, identifier) => buildActor(c, identifier))
    .mapHandle(async (c, username) => {
      const actor = await repoOf(c.data).findActorByHandle(username);
      return actor?.id ?? null;
    })
    .mapAlias((c, resource) => {
      // https://host/@handle (the profile page) resolves to the same actor.
      if (resource.origin !== c.canonicalOrigin) return null;
      const match = /^\/@([^/]+)\/?$/.exec(resource.pathname);
      return match?.[1] ? { username: match[1] } : null;
    })
    .setKeyPairsDispatcher(async (c, identifier) => {
      if (!(await repoOf(c.data).getActor(identifier))) return [];
      const stored = await ensureKeys(c.data, identifier);
      return Promise.all(
        stored.map(async (pair) => ({
          publicKey: await importJwk(pair.publicJwk, 'public'),
          privateKey: await importJwk(pair.privateJwk, 'private'),
        })),
      );
    });

  federation.setObjectDispatcher(Article, '/ap/articles/{id}', async (c, { id }) => {
    const entry = await loadPublishedPost(c.data, id);
    return entry ? buildArticle(c, entry) : null;
  });

  federation
    .setFollowersDispatcher('/users/{identifier}/followers', async (c, identifier) => {
      const followers = await c.data.store.listFollowers(identifier, { status: 'accepted' });
      return {
        items: followers.map((f) => ({
          id: new URL(f.uri),
          inboxId: f.inboxUrl ? new URL(f.inboxUrl) : null,
          endpoints: f.sharedInboxUrl ? { sharedInbox: new URL(f.sharedInboxUrl) } : null,
        })),
      };
    })
    .setCounter((c, identifier) => c.data.store.countFollowers(identifier));

  federation
    .setOutboxDispatcher('/users/{identifier}/outbox', async (c, identifier) => {
      const repo = repoOf(c.data);
      const blog = await repo.getBlogByActorId(identifier);
      if (!blog) return null;
      const entries = await repo.listPublishedEntries({ blogId: blog.id, limit: OUTBOX_LIMIT });
      return { items: await Promise.all(entries.map((entry) => buildCreate(c, entry))) };
    })
    .setCounter(async (c, identifier) => {
      const repo = repoOf(c.data);
      const blog = await repo.getBlogByActorId(identifier);
      if (!blog) return 0;
      return (await repo.listPublishedEntries({ blogId: blog.id, limit: OUTBOX_LIMIT })).length;
    });

  federation.setNodeInfoDispatcher('/nodeinfo/2.1', async (c) => {
    const usage = await c.data.store.instanceUsage();
    const settings = await repoOf(c.data).getInstanceSettings();
    return {
      software: { name: SOFTWARE_NAME, version: PLUGIN_VERSION },
      protocols: ['activitypub'],
      openRegistrations: settings.registrationMode === 'open',
      usage: { users: { total: usage.users }, localPosts: usage.posts, localComments: 0 },
    };
  });

  federation
    .setInboxListeners('/users/{identifier}/inbox', '/inbox')
    .on(Follow, async (c, follow) => {
      if (!follow.id || !follow.actorId || !follow.objectId) return;
      const target = c.parseUri(follow.objectId);
      if (target?.type !== 'actor') return;
      const repo = repoOf(c.data);
      const local = await repo.getActor(target.identifier);
      if (!local) return;
      const sender = await follow.getActor(c);
      if (!sender || !isActor(sender) || !sender.id) return;
      const localUri = c.getActorUri(local.id);
      if (await isBlocked(c.data, sender.id, local.id)) {
        await c.sendActivity(
          { identifier: local.id },
          sender,
          new Reject({
            id: new URL(`/ap/rejects/${crypto.randomUUID()}`, c.canonicalOrigin),
            actor: localUri,
            object: follow,
            to: sender.id,
          }),
        );
        return;
      }
      const remote = await saveRemoteActor(c, sender);
      const settings = await c.data.store.getBlogSettings(local.id);
      const { follower, created } = await c.data.store.upsertFollower({
        actorId: local.id,
        remoteActorId: remote.id,
        followUri: follow.id.href,
        status: settings.manuallyApprovesFollowers ? 'pending' : 'accepted',
      });
      if (follower.status === 'accepted') {
        await c.sendActivity({ identifier: local.id }, sender, acceptOf(c, localUri, follow));
      }
      if (created) await notifyFollow(c.data, local.id, remote, follower.status === 'pending');
    })
    .on(Undo, async (c, undo) => {
      if (!undo.actorId) return;
      const object = await undo.getObject(c);
      const repo = repoOf(c.data);
      if (object instanceof Follow) {
        const target = c.parseUri(object.objectId);
        if (target?.type !== 'actor') return;
        const remote = await repo.findRemoteActorByUri(undo.actorId.href);
        if (remote) await c.data.store.deleteFollowerByPair(target.identifier, remote.id);
      } else if ((object instanceof Like || object instanceof Announce) && object.id) {
        await c.data.store.removeReactionByActivity(object.id.href, undo.actorId.href);
        if (object instanceof Announce && object.objectId) {
          // The boost also leaves the timelines it was shown in (the booster's rows only).
          const remote = await repo.findRemoteActorByUri(undo.actorId.href);
          if (remote) {
            await repo.deleteInboxItemsByObjectAndActor(object.objectId.href, remote.id);
          }
        }
      }
    })
    .on(Accept, async (c, accept) => {
      // A remote actor accepted a Follow sent from here.
      const followId = followIdFromUri(c, accept.objectId);
      if (!followId || !accept.actorId) return;
      const repo = repoOf(c.data);
      const follow = await repo.getFollow(followId);
      if (!follow?.remoteActorId) return;
      const remote = await repo.getRemoteActor(follow.remoteActorId);
      if (remote?.uri !== accept.actorId.href) return;
      await repo.updateFollow(follow.id, { status: 'accepted' });
    })
    .on(Reject, async (c, reject) => {
      const followId = followIdFromUri(c, reject.objectId);
      if (!followId || !reject.actorId) return;
      const repo = repoOf(c.data);
      const follow = await repo.getFollow(followId);
      if (!follow?.remoteActorId) return;
      const remote = await repo.getRemoteActor(follow.remoteActorId);
      if (remote?.uri !== reject.actorId.href) return;
      await repo.deleteFollow(follow.id);
    })
    .on(Create, async (c, create) => {
      if (!create.actorId || (await isBlocked(c.data, create.actorId))) return;
      const object = await create.getObject(c);
      if (!(object instanceof Article || object instanceof Note)) return;
      if (!isOwnObject(object, create.actorId)) return;
      await storeForFollowers(c, create.actorId, object, 'Create');
    })
    .on(Update, async (c, update) => {
      if (!update.actorId || (await isBlocked(c.data, update.actorId))) return;
      const object = await update.getObject(c);
      if (object instanceof Article || object instanceof Note) {
        if (!isOwnObject(object, update.actorId)) return;
        await storeForFollowers(c, update.actorId, object, 'Update');
      } else if (isActor(object) && object.id?.href === update.actorId.href) {
        // Profile change of an actor we already know.
        if (await repoOf(c.data).findRemoteActorByUri(object.id.href)) {
          await saveRemoteActor(c, object);
        }
      }
    })
    .on(Delete, async (c, del) => {
      const objectId = del.objectId;
      if (!del.actorId || !objectId) return;
      const repo = repoOf(c.data);
      if (objectId.href === del.actorId.href) {
        // The account is gone: it no longer follows anyone here.
        const remote = await repo.findRemoteActorByUri(objectId.href);
        if (remote) await c.data.store.deleteFollowersOfRemoteActor(remote.id);
        return;
      }
      // Only the copies received from this very actor are removed; other accounts
      // (even on the same server) cannot delete them.
      const remote = await repo.findRemoteActorByUri(del.actorId.href);
      if (!remote || objectId.origin !== del.actorId.origin) return;
      await repo.deleteInboxItemsByObjectAndActor(objectId.href, remote.id);
    })
    .on(Announce, async (c, announce) => {
      if (!announce.actorId || !announce.objectId) return;
      if (await isBlocked(c.data, announce.actorId)) return;
      const target = c.parseUri(announce.objectId);
      if (target?.type === 'object' && target.class === Article && target.values.id) {
        await c.data.store.addReaction({
          postId: target.values.id,
          actorUri: announce.actorId.href,
          kind: 'announce',
          activityUri: announce.id?.href ?? null,
        });
        return;
      }
      // A boost by someone a local user follows (e.g. an org re-publishing a member's article).
      const remote = await repoOf(c.data).findRemoteActorByUri(announce.actorId.href);
      if (!remote) return;
      const object = await fetchAnnounced(c, announce.objectId);
      if (object instanceof Article || object instanceof Note) {
        await storeForFollowers(c, announce.actorId, object, 'Announce');
      }
    })
    .on(Like, async (c, like) => {
      if (!like.actorId || !like.objectId) return;
      if (await isBlocked(c.data, like.actorId)) return;
      const target = c.parseUri(like.objectId);
      if (target?.type !== 'object' || target.class !== Article || !target.values.id) return;
      // Likes are only counted (design: no per-user reaction list).
      await c.data.store.addReaction({
        postId: target.values.id,
        actorUri: like.actorId.href,
        kind: 'like',
        activityUri: like.id?.href ?? null,
      });
    })
    .onError((_c, error) => {
      console.error('activitypub inbox error', error);
    });
}

export type { Actor };
