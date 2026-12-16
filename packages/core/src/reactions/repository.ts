import type { Id } from '../domain.ts';
import type { ReactionEmoji } from './emoji.ts';

export type AddReactionResult = 'added' | 'exists' | 'rate_limited';

/** Persistence of local users' reactions and of the per-blog switch. */
export interface ReactionRepository {
  /**
   * Adds the user's reaction. Each call first counts one add in the user's hourly window
   * (`windowStart`, ms) with one atomic upsert of a counter that removals never decrease, so
   * adding and removing in a loop still reaches the limit; past `max` nothing is inserted
   * ('rate_limited'). 'exists' when the user already reacted with that emoji.
   */
  addPostReaction(input: {
    postId: Id;
    blogId: Id;
    userId: Id;
    emoji: ReactionEmoji;
    at: Date;
    windowStart: number;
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
