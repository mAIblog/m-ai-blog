import type { Id } from '../domain.ts';
import type { PublishedEntry } from '../repository.ts';

export interface RemoteActorRecord {
  id: Id;
  uri: string;
  handle: string | null;
  host: string;
  type: string | null;
  displayName: string | null;
  /** Profile page for humans (the actor's `url`); falls back to `uri` when unknown. */
  url: string | null;
  inboxUrl: string | null;
  sharedInboxUrl: string | null;
  /** NodeInfo software.name of the actor's server (lower case), when known. */
  softwareName: string | null;
  fetchedAt: Date | null;
}

export type NewRemoteActor = Omit<RemoteActorRecord, 'id'>;

export type FollowStatus = 'pending' | 'accepted';

export interface FollowRecord {
  id: Id;
  followerUserId: Id;
  localBlogId: Id | null;
  remoteActorId: Id | null;
  status: FollowStatus;
  activityUri: string | null;
  createdAt: Date;
}

export type FollowTargetRef = { localBlogId: Id } | { remoteActorId: Id };

export interface InboxItemRecord {
  id: Id;
  userId: Id;
  /** Who delivered the object to this user: its author, or the actor that boosted it. */
  remoteActorId: Id | null;
  /** Actor URI of the verified author; Update / Delete are authorized against it. */
  authorUri: string | null;
  localBlogId: Id | null;
  activityType: string;
  objectUri: string;
  url: string | null;
  title: string | null;
  summary: string | null;
  contentHtml: string | null;
  publishedAt: Date | null;
  receivedAt: Date;
  readAt: Date | null;
}

export type NewInboxItem = Omit<
  InboxItemRecord,
  'id' | 'receivedAt' | 'readAt' | 'localBlogId' | 'authorUri'
> & { authorUri: string };

export type InboxItemContent = Pick<
  InboxItemRecord,
  'url' | 'title' | 'summary' | 'contentHtml' | 'publishedAt'
>;

export interface LocalFollower {
  followId: Id;
  userId: Id;
  name: string;
  /** Handle of the follower's own blog, when they have one. */
  handle: string | null;
  createdAt: Date;
}

export interface FollowRepository {
  getFollow(id: Id): Promise<FollowRecord | null>;
  findFollow(userId: Id, target: FollowTargetRef): Promise<FollowRecord | null>;
  /** Throws DomainError('conflict') when the user already follows the target. */
  insertFollow(input: {
    followerUserId: Id;
    localBlogId: Id | null;
    remoteActorId: Id | null;
    status: FollowStatus;
    activityUri?: string | null;
  }): Promise<FollowRecord>;
  updateFollow(
    id: Id,
    patch: Partial<Pick<FollowRecord, 'status' | 'activityUri'>>,
  ): Promise<FollowRecord | null>;
  deleteFollow(id: Id): Promise<void>;
  /** Newest first. */
  listFollowsByUser(userId: Id): Promise<FollowRecord[]>;
  listLocalFollowers(blogId: Id, limit: number): Promise<LocalFollower[]>;
  countLocalFollowers(blogId: Id): Promise<number>;
  /** Local users following the remote actor (pending follows included). */
  listFollowsOfRemoteActor(remoteActorId: Id): Promise<FollowRecord[]>;

  getRemoteActor(id: Id): Promise<RemoteActorRecord | null>;
  getRemoteActors(ids: Id[]): Promise<RemoteActorRecord[]>;
  findRemoteActorByUri(uri: string): Promise<RemoteActorRecord | null>;
  /** Insert or refresh by uri. */
  upsertRemoteActor(input: NewRemoteActor): Promise<RemoteActorRecord>;

  /** Insert or replace by (userId, objectUri). */
  /**
   * An object delivered by its verified author (`authorUri`). Replaces the user's stored
   * copy when that copy has the same author, including one that arrived through a boost;
   * a copy attributed to anyone else is left alone (null is returned).
   */
  saveAuthoredInboxItem(input: NewInboxItem): Promise<InboxItemRecord | null>;
  /** A boosted object: stored only when the user has no copy yet (never overwrites). */
  addBoostedInboxItem(input: NewInboxItem): Promise<InboxItemRecord | null>;
  /** The author revised the object: refreshes every stored copy of it, boosts included. */
  updateInboxItemsByAuthor(
    objectUri: string,
    authorUri: string,
    content: InboxItemContent,
  ): Promise<number>;
  /**
   * The object's own server says its author is `authorUri`: every stored copy is
   * re-attributed to that author and refreshed, whoever it was attributed to before.
   */
  reassignInboxItems(
    objectUri: string,
    authorUri: string,
    content: InboxItemContent,
  ): Promise<number>;
  /**
   * The author deleted the object: removes every stored copy of it, boosts included.
   * Copies without a recorded author count as authored by the actor that delivered them.
   */
  deleteInboxItemsByAuthor(objectUri: string, authorUri: string): Promise<number>;
  /** Undo of a boost: removes only the copies that this actor's boost delivered. */
  deleteBoostedInboxItems(objectUri: string, remoteActorId: Id): Promise<number>;
  /** Removes what a user received from an actor they no longer follow. */
  deleteInboxItemsOfActor(userId: Id, remoteActorId: Id): Promise<number>;
  /** Newest first (published date, then received date). */
  listInboxItems(userId: Id, limit: number): Promise<InboxItemRecord[]>;

  /** Published entries of several blogs, newest first. */
  listPublishedEntriesForBlogs(blogIds: Id[], limit: number): Promise<PublishedEntry[]>;
}
