import type { Id } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import type { Principal } from '../principal.ts';
import type { PostRecord } from '../repository.ts';
import { audit } from '../services/audit.ts';
import type { ServiceContext } from '../services/context.ts';
import {
  getBlogAccess,
  loadBlog,
  requireBlogCapability,
  requireSessionPrincipal,
} from '../services/permissions.ts';
import { isReactionEmoji, OTHER_REACTION, REACTION_EMOJIS, type ReactionEmoji } from './emoji.ts';

/**
 * A user adds at most this many reactions per clock hour (UTC). Every add counts, and removing
 * gives nothing back, so toggling a reaction on and off cannot get around the limit.
 */
export const REACTION_HOURLY_LIMIT = 60;
const HOUR_MS = 60 * 60 * 1000;

export interface ReactionCount {
  emoji: ReactionEmoji;
  count: number;
  /** The viewer reacted with this emoji. */
  reacted: boolean;
}

/**
 * Reactions of a post as anyone may see them: counts only, never who reacted (privacy). The
 * viewer's own choices are included for their buttons.
 */
export interface ReactionSummary {
  /** The blog takes reactions; when false nothing else is shown. */
  enabled: boolean;
  /** Local users and other servers together, one entry per emoji of the fixed set. */
  reactions: ReactionCount[];
  /** Reactions from other servers outside the fixed set (custom emoji and the like). */
  other: number;
  total: number;
  /** Boosts from other servers (null without federation). Not affected by the blog switch. */
  boosts: number | null;
}

export interface BlogReactionSettings {
  enabled: boolean;
}

const isPublic = (post: PostRecord | null): post is PostRecord =>
  post !== null && !post.deletedAt && post.publishedRevisionId !== null;

/**
 * Emoji reactions to published posts (design §7.7): signed-in users toggle one of a fixed set of
 * emoji; reactions from other servers come through the federation port. Only counts are public.
 */
export class ReactionService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  /** Counts of a published post (not_found otherwise), with the viewer's own reactions. */
  async summary(postId: Id, viewerUserId: Id | null = null): Promise<ReactionSummary> {
    const post = await this.#publicPost(postId);
    return this.#summaryOf(post, viewerUserId);
  }

  /**
   * Adds (`reacted: true`) or removes the viewer's reaction. Web sessions only: agents do not
   * react on the user's behalf. Idempotent: adding twice keeps one reaction.
   */
  async setReaction(
    principal: Principal,
    postId: Id,
    emoji: string,
    reacted: boolean,
  ): Promise<ReactionSummary> {
    requireSessionPrincipal(principal, 'reacting to posts');
    if (!isReactionEmoji(emoji)) {
      throw new DomainError('validation', 'unknown reaction', {
        field: 'emoji',
        reason: 'unknown_reaction',
      });
    }
    const { repo, clock } = this.#ctx;
    const post = await this.#publicPost(postId);
    const user = await repo.getUser(principal.userId);
    if (!user || user.status !== 'active') throw new DomainError('forbidden', 'account inactive');
    if (!(await repo.getBlogReactionsEnabled(post.blogId))) {
      throw new DomainError('invalid_state', 'this blog does not take reactions', {
        reason: 'reactions_disabled',
      });
    }
    if (reacted) {
      const at = clock.now();
      const windowStart = Math.floor(at.getTime() / HOUR_MS) * HOUR_MS;
      const result = await repo.addPostReaction({
        postId: post.id,
        blogId: post.blogId,
        userId: principal.userId,
        emoji,
        at,
        windowStart,
        max: REACTION_HOURLY_LIMIT,
      });
      if (result === 'rate_limited') {
        throw new DomainError('rate_limited', 'too many reactions in this hour', {
          reason: 'reaction_limit',
          limit: REACTION_HOURLY_LIMIT,
          retry_after: Math.max(1, Math.ceil((windowStart + HOUR_MS - at.getTime()) / 1000)),
        });
      }
    } else {
      await repo.removePostReaction({ postId: post.id, userId: principal.userId, emoji });
    }
    return this.#summaryOf(post, principal.userId);
  }

  /**
   * Whether a remote reaction to the post may be recorded (the federation plugin asks): the post
   * is public and its blog takes reactions. Returns the owning actor for block checks.
   */
  async remoteTarget(postId: Id): Promise<{ postId: Id; blogId: Id; ownerActorId: Id } | null> {
    const post = await this.#ctx.repo.getPost(postId);
    if (!isPublic(post)) return null;
    if (!(await this.#ctx.repo.getBlogReactionsEnabled(post.blogId))) return null;
    return { postId: post.id, blogId: post.blogId, ownerActorId: post.ownerActorId };
  }

  async getBlogSettings(principal: Principal, blogId: Id): Promise<BlogReactionSettings> {
    const { repo } = this.#ctx;
    const blog = await loadBlog(repo, blogId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('read_drafts')) throw notFound('blog');
    return { enabled: await repo.getBlogReactionsEnabled(blog.id) };
  }

  /** Web session and the blog's manage capability (owner / org owner or admin); audited. */
  async updateBlogSettings(
    principal: Principal,
    blogId: Id,
    patch: Partial<BlogReactionSettings>,
  ): Promise<BlogReactionSettings> {
    requireSessionPrincipal(principal, 'changing reaction settings');
    const { repo } = this.#ctx;
    const blog = await loadBlog(repo, blogId);
    await requireBlogCapability(repo, blog, principal, 'manage');
    if (patch.enabled !== undefined) {
      const before = await repo.getBlogReactionsEnabled(blog.id);
      if (before !== patch.enabled) {
        await repo.setBlogReactionsEnabled(blog.id, patch.enabled, principal.userId);
        await audit(this.#ctx, principal, {
          blogId: blog.id,
          action: 'reactions.update',
          targetType: 'blog',
          targetId: blog.id,
          metadata: { enabled: patch.enabled },
        });
      }
    }
    return { enabled: await repo.getBlogReactionsEnabled(blog.id) };
  }

  async #publicPost(postId: Id): Promise<PostRecord> {
    const post = await this.#ctx.repo.getPost(postId);
    if (!isPublic(post)) throw notFound('post');
    return post;
  }

  async #summaryOf(post: PostRecord, viewerUserId: Id | null): Promise<ReactionSummary> {
    const { repo, federation } = this.#ctx;
    const remotePromise = federation
      ? federation.countReactions(post.id).catch((error: unknown) => {
          console.error('remote reaction count failed', error);
          return null;
        })
      : Promise.resolve(null);
    const [enabled, remote] = await Promise.all([
      repo.getBlogReactionsEnabled(post.blogId),
      remotePromise,
    ]);
    const boosts = remote ? remote.announces : null;
    if (!enabled) return { enabled, reactions: [], other: 0, total: 0, boosts };
    const [local, mine] = await Promise.all([
      repo.countPostReactions(post.id),
      viewerUserId ? repo.listUserPostReactions(post.id, viewerUserId) : Promise.resolve([]),
    ]);
    const remoteEmojis = remote?.emojis ?? {};
    const reactions = REACTION_EMOJIS.map((emoji) => ({
      emoji,
      count: (local[emoji] ?? 0) + (remoteEmojis[emoji] ?? 0),
      reacted: mine.includes(emoji),
    }));
    const other = remoteEmojis[OTHER_REACTION] ?? 0;
    const total = reactions.reduce((n, r) => n + r.count, other);
    return { enabled, reactions, other, total, boosts };
  }
}
