// Database access goes through Drizzle (packages/db); only non-DB infrastructure is abstracted here.
import type { ContactMessage } from './contact/message.ts';
import type { ContactFormRef } from './contact/repository.ts';
import type { RemoteActorRecord } from './follow/repository.ts';
import type { BlockRule } from './moderation/match.ts';
import type { ActorRecord } from './repository.ts';

export interface BlobObject {
  key: string;
  size: number;
  contentType: string | null;
  body: ReadableStream<Uint8Array>;
}

export interface BlobPutOptions {
  contentType?: string;
}

export interface BlobHead {
  key: string;
  size: number;
  contentType: string | null;
}

export interface BlobStore {
  put(
    key: string,
    body: ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array | string,
    options?: BlobPutOptions,
  ): Promise<void>;
  get(key: string): Promise<BlobObject | null>;
  head(key: string): Promise<BlobHead | null>;
  delete(key: string): Promise<void>;
}

export type JobMessage =
  | { type: 'post.publish'; postId: string; revisionId: string }
  /** Delivers a published post to other servers once its grace period is over. */
  | { type: 'post.federate'; postId: string }
  | { type: 'federation.deliver'; activityId: string; inbox: string }
  /** A job owned by a plugin (plugin SDK `jobs`). */
  | { type: 'plugin.job'; plugin: string; job: string; payload: unknown }
  /**
   * A contact form message on its way to email recipients and / or a webhook. The message lives
   * only in the queue (never in D1). `pending` lists what is still to deliver ('webhook',
   * 'email:<userId>'; everything when absent) so a retry does not repeat what already went out.
   */
  | {
      type: 'contact.deliver';
      /** Random id of the message, the same on every retry. */
      id: string;
      form: ContactFormRef;
      message: ContactMessage;
      receivedAt: string;
      pending?: string[];
      attempt?: number;
    };

export interface JobQueue<T = JobMessage> {
  send(message: T, options?: { delaySeconds?: number }): Promise<void>;
  sendBatch(messages: T[]): Promise<void>;
}

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface RenderWarning {
  code: string;
  message: string;
  line?: number;
}

export interface RenderResult {
  html: string;
  excerpt: string;
  warnings?: RenderWarning[];
}

/** Markdown -> HTML. Implemented by packages/markdown; injected by the server. */
export interface Renderer {
  render(markdown: string): Promise<RenderResult>;
}

export interface RemoteFollower {
  /** Id of the follower relation (for approve / reject / remove). */
  id: string;
  actor: RemoteActorRecord;
  status: 'pending' | 'accepted';
  createdAt: Date;
}

/** A copy of a remote article that a local org lists; the original stays canonical. */
export interface SyndicatedArticle {
  id: string;
  objectUri: string;
  /** The article's page on its author's server (rel=canonical). */
  url: string;
  title: string | null;
  summary: string | null;
  /** Remote HTML; sanitized when stored, sanitize again before rendering. */
  contentHtml: string | null;
  publishedAt: Date | null;
  updatedAt: Date | null;
  listedAt: Date;
  author: { uri: string; name: string; handle: string | null; host: string; url: string };
}

/**
 * Federation (remote follows). Provided by a plugin (ActivityPub); null when no plugin
 * provides it, in which case only same-instance follows work.
 */
export interface FederationPort {
  /** Resolves `@user@host` or an actor / profile URL and stores it in remote_actors. */
  resolveActor(query: string): Promise<RemoteActorRecord>;
  /** Sends a Follow from the local actor; returns the activity URI to store on the follow. */
  sendFollow(input: {
    follower: ActorRecord;
    target: RemoteActorRecord;
    followId: string;
  }): Promise<{ activityUri: string }>;
  sendUnfollow(input: {
    follower: ActorRecord;
    target: RemoteActorRecord;
    activityUri: string | null;
  }): Promise<void>;
  listFollowers(actorId: string, options?: { limit?: number }): Promise<RemoteFollower[]>;
  countFollowers(actorId: string): Promise<number>;
  /** Remote articles a local org re-publishes (design §7.1), newest first. */
  listSyndicatedArticles(
    orgActorId: string,
    options?: { limit?: number },
  ): Promise<SyndicatedArticle[]>;
  getSyndicatedArticle(orgActorId: string, id: string): Promise<SyndicatedArticle | null>;
  /**
   * Likes, emoji reactions and boosts a published local post received from remote actors.
   * `likes` counts Like and EmojiReact together; `emojis` splits them by ReactionKey (a plain
   * Like is ❤️, anything outside the fixed set is `other`; design §7.7).
   */
  countReactions(
    postId: string,
  ): Promise<{ likes: number; announces: number; emojis: Record<string, number> }>;
  /**
   * Moderation (design §7.6): removes the followers that fall under a new block, of one local
   * actor (a user's own block) or of every local actor (`null`: a server the instance
   * suspended). Returns how many were removed.
   */
  removeBlockedFollowers(input: { localActorId: string | null; rule: BlockRule }): Promise<number>;
}

/** One language version of a post (design §6 i18n plugin). */
export interface TranslationVersion {
  postId: string;
  locale: string;
  /** The post the other versions were translated from. */
  source: boolean;
}

/** A language version with the group it belongs to (the group id is the source post's id). */
export interface TranslationGroupMember extends TranslationVersion {
  groupId: string;
}

/** Translation groups of posts; provided by an i18n plugin. */
export interface TranslationPort {
  /** Every language version of the post's group, itself included; [] when it has none. */
  versionsOf(postId: string): Promise<TranslationVersion[]>;
  /**
   * Every member of every group that has two or more versions, in one call (the sitemap).
   * Deleted and unpublished posts may be included; the caller filters them.
   */
  listGroups?(): Promise<TranslationGroupMember[]>;
}

/**
 * Per-post presentation decided by a plugin (e.g. the Zenn importer): where the canonical copy of
 * an article lives and which withheld posts may still be listed in feeds.
 */
export interface PostMetaPort {
  /** rel=canonical of a published post when it is not this site (e.g. the original on Zenn). */
  canonicalUrlOf(postId: string): Promise<string | null>;
  /**
   * Published posts whose delivery to other servers was withheld but that should still appear in
   * RSS / Atom feeds, newest first (at most `limit`). Other posts in the list are ignored.
   */
  feedListedPostIds(query: { blogId: string | null; limit: number }): Promise<string[]>;
  /** Posts whose canonical copy lives on another site; the sitemap leaves them out. */
  externalCanonicalPostIds?(): Promise<string[]>;
}

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };
