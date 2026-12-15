// Database access goes through Drizzle (packages/db); only non-DB infrastructure is abstracted here.
import type { RemoteActorRecord } from './follow/repository.ts';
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
  | { type: 'plugin.job'; plugin: string; job: string; payload: unknown };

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
  /** Likes and boosts a published local post received from remote actors. */
  countReactions(postId: string): Promise<{ likes: number; announces: number }>;
}

/** One language version of a post (design §6 i18n plugin). */
export interface TranslationVersion {
  postId: string;
  locale: string;
  /** The post the other versions were translated from. */
  source: boolean;
}

/** Translation groups of posts; provided by an i18n plugin. */
export interface TranslationPort {
  /** Every language version of the post's group, itself included; [] when it has none. */
  versionsOf(postId: string): Promise<TranslationVersion[]>;
}

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };
