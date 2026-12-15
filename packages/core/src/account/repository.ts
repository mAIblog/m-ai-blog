import type { Id } from '../domain.ts';

/** What deleting an account needs beyond the other repositories (design §3.1). */
export interface AccountRepository {
  /** Posts of the blog that reached other servers and are still up (not deleted, published). */
  listFederatedPostIds(blogId: Id): Promise<Id[]>;
  /** Posts of the blog that are not deleted (drafts included). */
  countPostsOfBlog(blogId: Id): Promise<number>;
  /**
   * Deletes the account in one D1 batch (one transaction): withdraws the user's approvals of
   * scheduled posts (those posts go back to awaiting_approval), deletes the given actors (and
   * through the foreign keys their blogs with posts, revisions, assets rows and the rest; the
   * blogs' audit rows and inbox copies explicitly), then the user row (sessions, sign-in
   * methods, memberships, follows and notifications by cascade). Every statement is guarded:
   * nothing changes and the result is false when the user is gone, is the last active admin,
   * is the only owner of an org with other members, or someone joined an org in `purge`.
   */
  deleteAccountGuarded(input: {
    userId: Id;
    /** The user's own actor and the orgs where the user is the only member (`org: true`). */
    purge: Array<{ actorId: Id; blogId: Id | null; org: boolean }>;
    at: Date;
  }): Promise<boolean>;
  /**
   * Counts one re-authentication attempt of the user and returns the count in the current
   * window (a window older than `windowMs` starts over at 1). One atomic upsert, so parallel
   * requests each get a distinct count and cannot all pass the limit.
   */
  hitReauthAttempt(userId: Id, at: Date, windowMs: number): Promise<number>;
  /** Forgets the user's re-authentication attempts (after one succeeded). */
  clearReauthAttempts(userId: Id): Promise<void>;
}
