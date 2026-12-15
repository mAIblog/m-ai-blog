// The request the main Worker sends over the OGP service binding, and the R2 key of its image.

/** Bump when the layout changes: old images are then regenerated under new keys. */
export const DESIGN_VERSION = 'b1';

export const THEMES = ['light', 'night'] as const;
export type Theme = (typeof THEMES)[number];

export interface PostCard {
  kind: 'post';
  title: string;
  blogName: string;
  /** e.g. @sora@blog.example */
  handle: string;
  /** YYYY.MM.DD, or null for a post without a publish date */
  date: string | null;
  emoji: string | null;
  topics: string[];
}

export interface BlogCard {
  kind: 'blog';
  title: string;
  description: string | null;
  handle: string;
  /** YYYY.MM.DD the blog was created */
  since: string | null;
}

export type Card = PostCard | BlogCard;

export interface RenderRequest {
  /** Post id, or blog id for a blog card. */
  id: string;
  /** Revision id of a post; a content hash for a blog card. */
  version: string;
  theme: Theme;
  card: Card;
  /** Generate and store only (publish hook): answer at once, render in the background. */
  warm: boolean;
}

const ID = /^[A-Za-z0-9_-]{1,80}$/;

/** R2 key: ogp/{postId}/{revisionId}-{design}-{theme}.png (blogs: ogp/blog/{blogId}/...). */
export function imageKey(
  request: Pick<RenderRequest, 'id' | 'version' | 'theme' | 'card'>,
): string {
  const prefix = request.card.kind === 'blog' ? `ogp/blog/${request.id}` : `ogp/${request.id}`;
  return `${prefix}/${request.version}-${DESIGN_VERSION}-${request.theme}.png`;
}

/** Prefix holding every image of a post (all revisions, designs and themes). */
export const postPrefix = (postId: string): string => `ogp/${postId}/`;

export const isId = (value: unknown): value is string =>
  typeof value === 'string' && ID.test(value);

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : null;

function parseCard(value: unknown): Card | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const title = text(v.title, 400);
  const handle = text(v.handle, 200) ?? '';
  if (!title) return null;
  if (v.kind === 'post') {
    const date = text(v.date, 10);
    return {
      kind: 'post',
      title,
      blogName: text(v.blogName, 200) ?? '',
      handle,
      date: date && /^\d{4}\.\d{2}\.\d{2}$/.test(date) ? date : null,
      emoji: text(v.emoji, 32),
      topics: Array.isArray(v.topics) ? v.topics.flatMap((t) => text(t, 40) ?? []).slice(0, 3) : [],
    };
  }
  if (v.kind === 'blog') {
    const since = text(v.since, 10);
    return {
      kind: 'blog',
      title,
      description: text(v.description, 600),
      handle,
      since: since && /^\d{4}\.\d{2}\.\d{2}$/.test(since) ? since : null,
    };
  }
  return null;
}

/** Validates the JSON body of POST /render; null when it is not a usable request. */
export function parseRenderRequest(body: unknown): RenderRequest | null {
  if (typeof body !== 'object' || body === null) return null;
  const b = body as Record<string, unknown>;
  const card = parseCard(b.card);
  if (!card || !isId(b.id) || !isId(b.version)) return null;
  const theme = THEMES.find((t) => t === b.theme) ?? 'light';
  return { id: b.id, version: b.version, theme, card, warm: b.warm === true };
}
