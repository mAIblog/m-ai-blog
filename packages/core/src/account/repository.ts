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
}
