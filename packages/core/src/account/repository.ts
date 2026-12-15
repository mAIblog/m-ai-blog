import type { Id } from '../domain.ts';

/** What deleting an account needs beyond the other repositories (design §3.1). */
export interface AccountRepository {
  /** Posts of the blog that reached other servers and are still up (not deleted, published). */
  listFederatedPostIds(blogId: Id): Promise<Id[]>;
  /** Posts of the blog that are not deleted (drafts included). */
  countPostsOfBlog(blogId: Id): Promise<number>;
  /**
   * Invalidates every active approval the user gave. Scheduled posts that waited on one go back
   * to awaiting_approval (another approver decides). Returns the ids of those posts.
   */
  withdrawApprovalsOf(userId: Id, at: Date): Promise<Id[]>;
  /**
   * Deletes the actor and, through the foreign keys, its blog with posts, revisions,
   * suggestions, approvals, assets (rows), agent policy, edit grants and local follows. The
   * blog's audit rows and the copies of its posts in local timelines go too.
   */
  purgeActor(actorId: Id, blogId: Id | null): Promise<void>;
  /**
   * Counts one re-authentication attempt of the user and returns the count in the current
   * window (a window older than `windowMs` starts over at 1). One atomic upsert, so parallel
   * requests each get a distinct count and cannot all pass the limit.
   */
  hitReauthAttempt(userId: Id, at: Date, windowMs: number): Promise<number>;
  /** Forgets the user's re-authentication attempts (after one succeeded). */
  clearReauthAttempts(userId: Id): Promise<void>;
}
