import type { Id } from '../domain.ts';
import { notFound } from '../errors.ts';
import { buildAtom, buildRss, type Feed, type FeedItem } from '../feed.ts';
import type { ActorRecord, PublishedEntry } from '../repository.ts';
import { topicsFromFrontmatter } from '../search/query.ts';
import { compareRevisionDisplayLevels } from '../settings/revision-display.ts';
import type { ServiceContext } from './context.ts';
import {
  effectiveRevisionDisplay,
  RevisionService,
  type EffectiveRevisionDisplay,
  type PublishedVersion,
} from './revision-service.ts';

export interface PublicActor {
  handle: string;
  kind: ActorRecord['kind'];
  displayName: string;
  summary: string | null;
}

export interface PublicPostSummary {
  id: Id;
  slug: string;
  title: string;
  excerpt: string | null;
  publishedAt: Date | null;
}

export interface PublicProfile {
  actor: PublicActor;
  blog: { id: Id; title: string; description: string | null };
  posts: PublicPostSummary[];
}

export interface PublicPost {
  id: Id;
  slug: string;
  title: string;
  html: string;
  excerpt: string | null;
  publishedAt: Date | null;
  /** rel=canonical when the canonical copy lives elsewhere (e.g. an article imported from Zenn). */
  canonicalUrl: string | null;
  /** Zenn-style frontmatter of the published revision, for themes (eye-catch emoji, tech/idea). */
  emoji: string | null;
  articleType: 'tech' | 'idea' | null;
  /**
   * Topics of the published revision, normalized as topic pages use them (publicTopics), for the
   * topic links, keywords and article:tag.
   */
  topics: string[];
  /** False when the frontmatter says `toc: false`: the page shows no table of contents. */
  toc: boolean;
  author: PublicActor;
  /** The member who wrote an org post, when the org shows authors. */
  writer: { name: string; handle: string | null } | null;
  revisionDisplay: {
    level: EffectiveRevisionDisplay['level'];
    clampedByCap: boolean;
    /** Present from level `updated`. */
    updatedAt?: Date;
    /** Present from level `history`. */
    history?: PublishedVersion[];
    diffAvailable: boolean;
  };
}

export type FeedFormat = 'rss' | 'atom';

const FEED_LIMIT = 20;

const toPublicActor = (actor: ActorRecord): PublicActor => ({
  handle: actor.handle,
  kind: actor.kind,
  displayName: actor.displayName,
  summary: actor.summary,
});

export const postUrl = (baseUrl: string, handle: string, slug: string): string =>
  `${baseUrl}/@${handle}/${slug}`;

/** Read models for public pages and feeds; never exposes drafts. */
export class PublicService {
  readonly #ctx: ServiceContext;
  readonly #revisions: RevisionService;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
    this.#revisions = new RevisionService(ctx);
  }

  async getProfile(
    handle: string,
    options: { limit?: number; offset?: number } = {},
  ): Promise<PublicProfile> {
    const { repo } = this.#ctx;
    const { actor, blog } = await this.#blogByHandle(handle);
    const posts = await repo.listPosts({
      blogId: blog.id,
      visibility: 'published',
      limit: Math.min(options.limit ?? 20, 100),
      offset: options.offset ?? 0,
    });
    const revisions = new Map(
      (
        await repo.getRevisions(
          posts.flatMap((p) => (p.publishedRevisionId ? [p.publishedRevisionId] : [])),
        )
      ).map((r) => [r.id, r]),
    );
    return {
      actor: toPublicActor(actor),
      blog: { id: blog.id, title: blog.title, description: blog.description },
      posts: posts.map((post) => {
        const rev = revisions.get(post.publishedRevisionId ?? '');
        return {
          id: post.id,
          slug: post.slug,
          title: rev?.title ?? '',
          excerpt: rev?.excerpt ?? null,
          publishedAt: post.publishedAt,
        };
      }),
    };
  }

  async getPost(handle: string, slug: string): Promise<PublicPost> {
    const { repo, renderer } = this.#ctx;
    const { actor, blog } = await this.#blogByHandle(handle);
    const post = await repo.getPostBySlug(blog.id, slug);
    if (!post || post.deletedAt || !post.publishedRevisionId) throw notFound('post');
    const revision = await repo.getRevision(post.publishedRevisionId);
    if (!revision) throw notFound('post');
    const rendered =
      revision.html === null
        ? await renderer.render(revision.bodyMd)
        : { html: revision.html, excerpt: revision.excerpt };

    const display = await effectiveRevisionDisplay(repo, blog, post);
    const revisionDisplay: PublicPost['revisionDisplay'] = {
      level: display.level,
      clampedByCap: display.clampedByCap,
      diffAvailable: display.level === 'diff',
    };
    if (compareRevisionDisplayLevels(display.level, 'updated') >= 0) {
      const history = await this.#revisions.history(null, post.id);
      if (history.updatedAt) revisionDisplay.updatedAt = history.updatedAt;
      if (compareRevisionDisplayLevels(display.level, 'history') >= 0) {
        revisionDisplay.history = history.versions;
      }
    }
    return {
      id: post.id,
      slug: post.slug,
      title: revision.title,
      html: rendered.html,
      excerpt: rendered.excerpt,
      publishedAt: post.publishedAt,
      canonicalUrl: await this.#canonicalUrlOf(post.id),
      ...articleMeta(revision.frontmatterJson),
      author: toPublicActor(actor),
      writer: await this.#writerOf(actor, post.authorUserId),
      revisionDisplay,
    };
  }

  async #canonicalUrlOf(postId: Id): Promise<string | null> {
    const port = this.#ctx.postMeta;
    if (!port) return null;
    try {
      const url = await port.canonicalUrlOf(postId);
      return url?.startsWith('https://') ? url : null;
    } catch (error) {
      console.error('canonical lookup failed', error);
      return null;
    }
  }

  /**
   * Feed entries: delivered posts, plus withheld posts a plugin asks to list (e.g. imported
   * articles the author chose to keep off other servers but in RSS).
   */
  async #feedEntries(blogId: Id | null): Promise<PublishedEntry[]> {
    const { repo, postMeta } = this.#ctx;
    const delivered = await repo.listPublishedEntries({
      ...(blogId && { blogId }),
      limit: FEED_LIMIT,
      federatedOnly: true,
    });
    if (!postMeta) return delivered;
    let ids: string[] = [];
    try {
      ids = (await postMeta.feedListedPostIds({ blogId, limit: FEED_LIMIT })).slice(0, FEED_LIMIT);
    } catch (error) {
      console.error('feed listing lookup failed', error);
    }
    if (ids.length === 0) return delivered;
    const listed = (
      await repo.listPublishedEntries({
        ...(blogId && { blogId }),
        limit: FEED_LIMIT,
        postIds: ids,
      })
    ).filter((e) => e.post.federationState === 'withheld');
    const seen = new Set(delivered.map((e) => e.post.id));
    return [...delivered, ...listed.filter((e) => !seen.has(e.post.id))]
      .toSorted((a, b) => entryTime(b) - entryTime(a))
      .slice(0, FEED_LIMIT);
  }

  async #writerOf(owner: ActorRecord, authorUserId: Id | null): Promise<PublicPost['writer']> {
    if (owner.kind !== 'org' || !authorUserId) return null;
    const { repo } = this.#ctx;
    const org = await repo.getOrg(owner.id);
    if (!org?.showPostAuthor) return null;
    const personal = await repo.findActorByUserId(authorUserId);
    if (personal) return { name: personal.displayName, handle: personal.handle };
    const user = await repo.getUser(authorUserId);
    return user ? { name: user.name, handle: null } : null;
  }

  async instanceFeed(baseUrl: string, format: FeedFormat): Promise<string> {
    const { repo } = this.#ctx;
    const settings = await repo.getInstanceSettings();
    // Feeds are delivery too: a post appears once its grace period is over (design §4).
    const entries = await this.#feedEntries(null);
    return render(format, {
      title: settings.name,
      description: null,
      link: `${baseUrl}/`,
      selfUrl: `${baseUrl}/feed.xml`,
      updatedAt: latest(entries),
      items: entries.map((e) => toItem(baseUrl, e)),
    });
  }

  async blogFeed(baseUrl: string, handle: string, format: FeedFormat): Promise<string> {
    const { actor, blog } = await this.#blogByHandle(handle);
    const entries = await this.#feedEntries(blog.id);
    return render(format, {
      title: blog.title,
      description: blog.description,
      link: `${baseUrl}/@${actor.handle}`,
      selfUrl: `${baseUrl}/@${actor.handle}/feed.xml`,
      updatedAt: latest(entries),
      items: entries.map((e) => toItem(baseUrl, e)),
    });
  }

  async #blogByHandle(handle: string) {
    const { repo } = this.#ctx;
    const actor = await repo.findActorByHandle(handle);
    if (!actor) throw notFound('blog');
    const blog = await repo.getBlogByActorId(actor.id);
    if (!blog) throw notFound('blog');
    return { actor, blog };
  }
}

function toItem(baseUrl: string, entry: PublishedEntry): FeedItem {
  const link = postUrl(baseUrl, entry.actor.handle, entry.post.slug);
  const publishedAt = entry.post.publishedAt ?? entry.revision.createdAt;
  return {
    id: link,
    title: entry.revision.title,
    link,
    publishedAt,
    updatedAt: entry.revision.publishedAt ?? publishedAt,
    summary: entry.revision.excerpt,
    contentHtml: entry.revision.html,
    authorName: entry.actor.displayName,
  };
}

const entryTime = (e: PublishedEntry): number =>
  (e.post.publishedAt ?? e.revision.publishedAt ?? e.revision.createdAt).getTime();

function frontmatterRecord(frontmatter: unknown): Record<string, unknown> {
  let value = frontmatter;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Whether a revision's frontmatter allows a table of contents (only `toc: false` turns it off). */
export function tocEnabled(frontmatter: unknown): boolean {
  return frontmatterRecord(frontmatter).toc !== false;
}

/**
 * Topics of a revision's frontmatter for a public page, normalized as the topic pages index them
 * (normalizeTopic: trimmed, ASCII lowercased, at most 64 chars), unique, at most 20. Used for the
 * topic links, keywords and article:tag alike.
 */
export function publicTopics(frontmatter: unknown): string[] {
  return topicsFromFrontmatter(frontmatterRecord(frontmatter)).slice(0, 20);
}

/** Eye-catch emoji, article type, topics and toc switch from Zenn-style frontmatter (absent or malformed: null / []). */
function articleMeta(
  frontmatter: unknown,
): Pick<PublicPost, 'emoji' | 'articleType' | 'topics' | 'toc'> {
  const record = frontmatterRecord(frontmatter);
  const emoji =
    typeof record.emoji === 'string' && record.emoji.trim() !== '' && record.emoji.length <= 32
      ? record.emoji.trim()
      : null;
  const articleType = record.type === 'tech' || record.type === 'idea' ? record.type : null;
  return { emoji, articleType, topics: publicTopics(record), toc: record.toc !== false };
}

function latest(entries: PublishedEntry[]): Date {
  const times = entries.map(entryTime);
  return times.length > 0 ? new Date(Math.max(...times)) : new Date(0);
}

const render = (format: FeedFormat, feed: Feed): string =>
  format === 'atom' ? buildAtom(feed) : buildRss(feed);
