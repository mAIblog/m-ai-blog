// Emoji reactions to posts (design §7.7). Local users pick from a fixed set; reactions from other
// servers (Like, Misskey-style EmojiReact) are mapped onto the same set, and anything else
// (custom emoji, other Unicode emoji) is counted as "other".

/** The reactions people can pick on a post page, in display order. */
export const REACTION_EMOJIS = ['👍', '❤️', '🎉', '😄', '🤔'] as const;
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

/** Bucket of remote reactions outside the fixed set (custom emoji, other Unicode emoji). */
export const OTHER_REACTION = 'other';
export type ReactionKey = ReactionEmoji | typeof OTHER_REACTION;

/** What a plain Like (Mastodon's favourite) counts as. */
export const LIKE_REACTION: ReactionEmoji = '❤️';

/** Longer content of a remote reaction is not an emoji anyone picked: counted as "other". */
const MAX_REACTION_CONTENT = 64;

// Variation selectors, joiners and skin tone modifiers: 👍🏽 is still 👍, ❤ is still ❤️.
const DECORATIONS = /[\u{FE0E}\u{FE0F}\u{200D}]|\p{Emoji_Modifier}/gu;
const bare = (value: string): string => value.replace(DECORATIONS, '');
const BY_BARE = new Map<string, ReactionEmoji>(REACTION_EMOJIS.map((e) => [bare(e), e]));

export const isReactionEmoji = (value: unknown): value is ReactionEmoji =>
  typeof value === 'string' && (REACTION_EMOJIS as readonly string[]).includes(value);

/**
 * The bucket of a reaction from another server. `like`: a Like activity (no content means a
 * plain favourite, counted as ❤️; Misskey puts the chosen emoji in `content`). `emoji_react`:
 * an EmojiReact, which needs content. Returns null when there is nothing to count.
 */
export function remoteReactionKey(
  content: string | null | undefined,
  activity: 'like' | 'emoji_react',
): ReactionKey | null {
  const value = (content ?? '').trim();
  if (!value) return activity === 'like' ? LIKE_REACTION : null;
  if (value.length > MAX_REACTION_CONTENT) return OTHER_REACTION;
  return BY_BARE.get(bare(value)) ?? OTHER_REACTION;
}
