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
  EmojiReact,
  Follow,
  isActor,
  Like,
  Note,
  Offer,
  Reject,
  Undo,
  Update,
  type Actor,
  type Object as ApObject,
} from '@fedify/vocab';
export { isOwnObject } from './content.ts';
import {
  approversOf,
  remoteReactionKey,
  MAIBLOG_HOMEPAGE_URL,
  MAIBLOG_REPOSITORY_URL,
  MAIBLOG_VERSION,
  SOFTWARE_NAME,
} from '@m-ai-blog/core';
import { contentOf, fetchAnnounced, isOwnObject } from './content.ts';
import {
  buildActor,
  buildActorTombstone,
  buildArticle,
  buildCreate,
  loadPublishedPost,
} from './objects.ts';
import {
  instanceBlocker,
  isBlocked,
  isInstanceBlocked,
  localBlocker,
  saveRemoteActor,
} from './remote.ts';
import {
  handleOffer,
  handleOfferDecision,
  handleUndoAnnounce,
  handleUndoOffer,
  refreshSubmissions,
  removeSubmissions,
} from './syndication.ts';
import type { KeyKind } from './store.ts';
import { repoOf, type ApData } from './types.ts';

export const FOLLOW_PATH = '/ap/follows/';

/** Text of a reaction's `content` (a language-tagged string reads as its text). */
const contentText = (content: { toString(): string } | null): string | null =>
  content === null ? null : content.toString();

/**
 * A Like or EmojiReact of a local article (design §7.7). Recorded only when the post is public,
 * its blog takes reactions, and the sender is blocked neither by the instance (suspended
 * servers) nor by the blog / its owner. Custom emoji and emoji outside the fixed set count as
 * 'other'. Only counts are kept visible (no list of who reacted).
 */
async function receiveReaction(
  c: InboxContext<ApData>,
  activity: Like | EmojiReact,
  kind: 'like' | 'emoji_react',
): Promise<void> {
  if (!activity.actorId || !activity.objectId) return;
  if (await isInstanceBlocked(c.data, activity.actorId)) return;
  const target = c.parseUri(activity.objectId);
  if (target?.type !== 'object' || target.class !== Article || !target.values.id) return;
  const emoji = remoteReactionKey(contentText(activity.content), kind);
  if (!emoji) return;
  const accepted = await c.data.plugin.services.reactions.remoteTarget(target.values.id);
  if (!accepted) return;
  if (await isBlocked(c.data, activity.actorId, accepted.ownerActorId)) return;
  await c.data.store.addReaction({
    postId: accepted.postId,
    actorUri: activity.actorId.href,
    kind: 'like',
    emoji,
    activityUri: activity.id?.href ?? null,
  });
}
const OUTBOX_LIMIT = 50;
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
 * An Article / Note sent by its author (the caller checked isOwnObject). Every stored
 * copy of the object is refreshed, including the ones that arrived through a boost, and
 * the author's followers get it in their timelines.
 */
async function storeAuthored(
  c: InboxContext<ApData>,
  author: URL,
  object: ApObject,
  activityType: 'Create' | 'Update',
): Promise<void> {
  if (!object.id) return;
  const repo = repoOf(c.data);
  const content = contentOf(object, object.id);
  await repo.updateInboxItemsByAuthor(object.id.href, author.href, content);
  const remote = await repo.findRemoteActorByUri(author.href);
  if (!remote) return;
  const follows = await repo.listFollowsOfRemoteActor(remote.id);
  const save = async () => {
    let refused = false;
    for (const follow of follows) {
      const saved = await repo.saveAuthoredInboxItem({
        ...content,
        userId: follow.followerUserId,
        remoteActorId: remote.id,
        authorUri: author.href,
        activityType,
        objectUri: object.id!.href,
      });
      if (!saved) refused = true;
    }
    return refused;
  };
  if (!(await save())) return;
  // A copy of this object is stored under another author (someone on the same server
  // claimed the id first). Being first proves nothing: the object's own server decides.
  const original = await fetchAnnounced(c, object.id);
  if (original?.author.href !== author.href) return;
  await repo.reassignInboxItems(object.id.href, author.href, contentOf(original.object, object.id));
  await save();
}

/**
 * A boost: the followers of the booster get the (fetched, verified) original, unless
 * they already have a copy. A boost never replaces anything.
 */
async function storeBoosted(
  c: InboxContext<ApData>,
  booster: URL,
  original: { object: Article | Note; author: URL },
): Promise<void> {
  const { object, author } = original;
  if (!object.id) return;
  const repo = repoOf(c.data);
  const remote = await repo.findRemoteActorByUri(booster.href);
  if (!remote) return;
  const content = contentOf(object, object.id);
  for (const follow of await repo.listFollowsOfRemoteActor(remote.id)) {
    await repo.addBoostedInboxItem({
      ...content,
      userId: follow.followerUserId,
      remoteActorId: remote.id,
      authorUri: author.href,
      activityType: 'Announce',
      objectUri: object.id.href,
    });
  }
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
    .setActorDispatcher('/users/{identifier}', async (c, identifier) => {
      const actor = await buildActor(c, identifier);
      if (actor) return actor;
      // A deleted account answers 410 Gone (design §3.1).
      const deleted = await c.data.store.getDeletedActor(identifier);
      return deleted ? buildActorTombstone(c, identifier, new Date(deleted.deletedAt)) : null;
    })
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
      let stored;
      if (await repoOf(c.data).getActor(identifier)) {
        stored = await ensureKeys(c.data, identifier);
      } else if (await c.data.store.getDeletedActor(identifier)) {
        // A deleted account still signs its last activities (the retractions) with the keys
        // it had; none are made for it any more.
        stored = await c.data.store.getKeys(identifier);
      } else {
        return [];
      }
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
      // Deliveries to 'followers' expand through here: blocked followers never get anything,
      // even if one slipped past the removal when the block was set (design §7.6).
      const [instance, local] = await Promise.all([
        instanceBlocker(c.data),
        localBlocker(c.data, identifier),
      ]);
      const allowed = followers.filter((f) => {
        const uri = new URL(f.uri);
        return !instance(uri) && !local(uri);
      });
      return {
        items: allowed.map((f) => ({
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
      const entries = await repo.listPublishedEntries({
        blogId: blog.id,
        limit: OUTBOX_LIMIT,
        federatedOnly: true,
      });
      return { items: await Promise.all(entries.map((entry) => buildCreate(c, entry))) };
    })
    .setCounter(async (c, identifier) => {
      const repo = repoOf(c.data);
      const blog = await repo.getBlogByActorId(identifier);
      if (!blog) return 0;
      return (
        await repo.listPublishedEntries({
          blogId: blog.id,
          limit: OUTBOX_LIMIT,
          federatedOnly: true,
        })
      ).length;
    });

  federation.setNodeInfoDispatcher('/nodeinfo/2.1', async (c) => {
    const usage = await c.data.store.instanceUsage();
    const settings = await repoOf(c.data).getInstanceSettings();
    return {
      software: {
        name: SOFTWARE_NAME,
        version: MAIBLOG_VERSION,
        repository: new URL(MAIBLOG_REPOSITORY_URL),
        homepage: new URL(MAIBLOG_HOMEPAGE_URL),
      },
      protocols: ['activitypub'],
      openRegistrations: settings.registrationMode === 'open',
      usage: { users: { total: usage.users }, localPosts: usage.posts, localComments: 0 },
    };
  });

  federation
    .setInboxListeners('/users/{identifier}/inbox', '/inbox')
    .on(Follow, async (c, follow) => {
      if (!follow.id || !follow.actorId || !follow.objectId) return;
      // A suspended server gets no answer at all (and its actor is not even fetched).
      if (await isInstanceBlocked(c.data, follow.actorId)) return;
      const target = c.parseUri(follow.objectId);
      if (target?.type !== 'actor') return;
      const repo = repoOf(c.data);
      const local = await repo.getActor(target.identifier);
      if (!local) return;
      const sender = await follow.getActor(c);
      if (!sender || !isActor(sender) || !sender.id) return;
      const localUri = c.getActorUri(local.id);
      if (await isBlocked(c.data, sender.id, local.id)) {
        if (await isInstanceBlocked(c.data, sender.id)) return;
        // Blocked by the blog or its owner: told no, like a rejected request.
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
      if (!undo.actorId || (await isInstanceBlocked(c.data, undo.actorId))) return;
      const object = await undo.getObject(c);
      const repo = repoOf(c.data);
      if (object instanceof Follow) {
        const target = c.parseUri(object.objectId);
        if (target?.type !== 'actor') return;
        const remote = await repo.findRemoteActorByUri(undo.actorId.href);
        if (remote) {
          await c.data.store.deleteFollowerByPair(target.identifier, remote.id, object.id?.href);
        }
      } else if (object instanceof Offer) {
        // An author takes a listing request or an edit grant back.
        if (object.actorId?.href === undo.actorId.href) {
          await handleUndoOffer(c, undo.actorId, object);
        }
      } else if (
        (object instanceof Like || object instanceof EmojiReact || object instanceof Announce) &&
        object.id
      ) {
        await c.data.store.removeReactionByActivity(object.id.href, undo.actorId.href);
        if (object instanceof Announce && object.objectId) {
          // The boost also leaves the timelines it was shown in (the booster's rows only).
          const remote = await repo.findRemoteActorByUri(undo.actorId.href);
          if (remote) await repo.deleteBoostedInboxItems(object.objectId.href, remote.id);
          // An org that listed a local post took it down.
          await handleUndoAnnounce(c, undo.actorId, object);
        }
      }
    })
    .on(Accept, async (c, accept) => {
      if (!accept.actorId || (await isInstanceBlocked(c.data, accept.actorId))) return;
      // An org accepted an article offered from here (design §7.1).
      if (await handleOfferDecision(c, accept)) return;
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
      if (!reject.actorId || (await isInstanceBlocked(c.data, reject.actorId))) return;
      if (await handleOfferDecision(c, reject)) return;
      const followId = followIdFromUri(c, reject.objectId);
      if (!followId || !reject.actorId) return;
      const repo = repoOf(c.data);
      const follow = await repo.getFollow(followId);
      if (!follow?.remoteActorId) return;
      const remote = await repo.getRemoteActor(follow.remoteActorId);
      if (remote?.uri !== reject.actorId.href) return;
      await repo.deleteFollow(follow.id);
    })
    .on(Offer, async (c, offer) => {
      if (!offer.actorId || (await isBlocked(c.data, offer.actorId))) return;
      await handleOffer(c, offer);
    })
    .on(Create, async (c, create) => {
      if (!create.actorId || (await isBlocked(c.data, create.actorId))) return;
      const object = await create.getObject(c);
      if (!(object instanceof Article || object instanceof Note)) return;
      if (!isOwnObject(object, create.actorId)) return;
      await storeAuthored(c, create.actorId, object, 'Create');
    })
    .on(Update, async (c, update) => {
      if (!update.actorId || (await isBlocked(c.data, update.actorId))) return;
      const object = await update.getObject(c);
      if (object instanceof Article || object instanceof Note) {
        if (!isOwnObject(object, update.actorId)) return;
        await storeAuthored(c, update.actorId, object, 'Update');
        await refreshSubmissions(c, update.actorId, object, update);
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
      if (await isInstanceBlocked(c.data, del.actorId)) return;
      const repo = repoOf(c.data);
      if (objectId.href === del.actorId.href) {
        // The account is gone: it no longer follows anyone here.
        const remote = await repo.findRemoteActorByUri(objectId.href);
        if (remote) await c.data.store.deleteFollowersOfRemoteActor(remote.id);
        return;
      }
      // Authorized against the stored author: the signer's own objects disappear everywhere
      // (copies that arrived through boosts included); nobody else's are touched, not even
      // those of another account on the same server.
      if (objectId.origin !== del.actorId.origin) return;
      await repo.deleteInboxItemsByAuthor(objectId.href, del.actorId.href);
      await removeSubmissions(c, objectId.href, del.actorId.href);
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
      const original = await fetchAnnounced(c, announce.objectId);
      if (original) {
        await storeBoosted(c, announce.actorId, original);
        return;
      }
      // FEP-1b12: a group forwards an Update of something it boosted. The embedded
      // activity only names the object; the content comes from the object's own server.
      const inner = await announce.getObject({
        documentLoader: c.documentLoader,
        contextLoader: c.contextLoader,
        crossOrigin: 'trust',
        suppressError: true,
      });
      if (!(inner instanceof Update) || !inner.objectId) return;
      const revised = await fetchAnnounced(c, inner.objectId);
      if (!revised?.object.id) return;
      await repoOf(c.data).updateInboxItemsByAuthor(
        revised.object.id.href,
        revised.author.href,
        contentOf(revised.object, revised.object.id),
      );
    })
    .on(Like, async (c, like) => receiveReaction(c, like, 'like'))
    // Misskey / Pleroma emoji reactions (litepub EmojiReact).
    .on(EmojiReact, async (c, react) => receiveReaction(c, react, 'emoji_react'))
    .onError((_c, error) => {
      console.error('activitypub inbox error', error);
    });
}

export type { Actor };
