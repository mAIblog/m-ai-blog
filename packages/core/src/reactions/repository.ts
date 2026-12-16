import type { Id } from '../domain.ts';
import type { ReactionEmoji } from './emoji.ts';

export type AddReactionResult = 'added' | 'exists' | 'rate_limited';

/** Persistence of local users' reactions and of the per-blog switch. */
export interface ReactionRepository {
  /**
   * Adds the user's reaction; one INSERT ... SELECT that only inserts while the user added fewer
   * than `max` reactions since `since` (concurrent requests cannot pass the limit). 'exists'
   * when the user already reacted with that emoji.
   */
  addPostReaction(input: {
    postId: Id;
    blogId: Id;
    userId: Id;
    emoji: ReactionEmoji;
    at: Date;
    since: Date;
    max: number;
  }): Promise<AddReactionResult>;
  /** false when there was no such reaction. */
  removePostReaction(input: { postId: Id; userId: Id; emoji: ReactionEmoji }): Promise<boolean>;
  /** Local reactions of a post per emoji. */
  countPostReactions(postId: Id): Promise<Record<string, number>>;
  /** The emojis the user reacted with on the post. */
  listUserPostReactions(postId: Id, userId: Id): Promise<ReactionEmoji[]>;
  /** Whether the blog takes reactions (true without a settings row). */
  getBlogReactionsEnabled(blogId: Id): Promise<boolean>;
  setBlogReactionsEnabled(blogId: Id, enabled: boolean, updatedByUserId: Id): Promise<void>;
}
