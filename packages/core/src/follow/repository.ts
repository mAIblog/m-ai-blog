import type { Id } from '../domain.ts';
import type { PublishedEntry } from '../repository.ts';

export interface RemoteActorRecord {
  id: Id;
  uri: string;
  handle: string | null;
  host: string;
  type: string | null;
  displayName: string | null;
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
  remoteActorId: Id | null;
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

export type NewInboxItem = Omit<InboxItemRecord, 'id' | 'receivedAt' | 'readAt' | 'localBlogId'>;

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
   * Stores the object for the user, or refreshes the copy received from the same actor.
   * A copy that came from another actor is never overwritten (null is returned).
   */
  upsertInboxItem(input: NewInboxItem): Promise<InboxItemRecord | null>;
  /** Removes the copies of an object that were received from this actor (never others'). */
  deleteInboxItemsByObjectAndActor(objectUri: string, remoteActorId: Id): Promise<number>;
  /** Removes what a user received from an actor they no longer follow. */
  deleteInboxItemsOfActor(userId: Id, remoteActorId: Id): Promise<number>;
  /** Newest first (published date, then received date). */
  listInboxItems(userId: Id, limit: number): Promise<InboxItemRecord[]>;

  /** Published entries of several blogs, newest first. */
  listPublishedEntriesForBlogs(blogIds: Id[], limit: number): Promise<PublishedEntry[]>;
}
