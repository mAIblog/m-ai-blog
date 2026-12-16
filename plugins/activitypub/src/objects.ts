import type { Context } from '@fedify/fedify';
import {
  Article,
  Create,
  Delete,
  Endpoints,
  Group,
  Image,
  Note,
  Person,
  PUBLIC_COLLECTION,
  Tombstone,
  Update,
  type Actor,
} from '@fedify/vocab';
import {
  compareRevisionDisplayLevels,
  effectiveRevisionDisplay,
  type ActorRecord,
  type PostRecord,
  type RevisionRecord,
} from '@m-ai-blog/core';
import { replaceFenceBlocks } from '@m-ai-blog/markdown';
import { Temporal } from 'temporal-polyfill';
import { repoOf, type ApData } from './types.ts';

export interface PublishedPost {
  post: PostRecord;
  revision: RevisionRecord;
  actor: ActorRecord;
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;',
  );

// Fedify's types use the global Temporal (esnext.temporal); the polyfill is structurally the same.
const instant = (date: Date) =>
  Temporal.Instant.fromEpochMilliseconds(date.getTime()) as unknown as globalThis.Temporal.Instant;

export const articleUri = (c: Context<ApData>, postId: string): URL =>
  c.getObjectUri(Article, { id: postId });

export const postPageUrl = (c: Context<ApData>, handle: string, slug: string): URL =>
  new URL(`/@${handle}/${slug}`, c.canonicalOrigin);

export async function buildActor(c: Context<ApData>, identifier: string): Promise<Actor | null> {
  const repo = repoOf(c.data);
  const actor = await repo.getActor(identifier);
  if (!actor) return null;
  const [blog, keys, settings] = await Promise.all([
    repo.getBlogByActorId(actor.id),
    c.getActorKeyPairs(identifier),
    c.data.store.getBlogSettings(actor.id),
  ]);
  const summary = blog?.description ?? actor.summary;
  const [icon, image] = blog ? await actorImages(c, blog.id) : [null, null];
  const values = {
    id: c.getActorUri(identifier),
    preferredUsername: actor.handle,
    name: actor.displayName,
    summary: summary ? `<p>${escapeHtml(summary)}</p>` : null,
    url: new URL(`/@${actor.handle}`, c.canonicalOrigin),
    inbox: c.getInboxUri(identifier),
    outbox: c.getOutboxUri(identifier),
    followers: c.getFollowersUri(identifier),
    endpoints: new Endpoints({ sharedInbox: c.getInboxUri() }),
    manuallyApprovesFollowers: settings.manuallyApprovesFollowers,
    publicKey: keys[0]?.cryptographicKey ?? null,
    assertionMethods: keys.map((key) => key.multikey),
    icon,
    image,
  };
  // Orgs are Group actors (FEP-1b12); users are Person actors.
  return actor.kind === 'org' ? new Group(values) : new Person(values);
}

/**
 * The blog's icon and header image (design §6.1) as the actor's icon / image. Only while the
 * instance allows blog appearance overrides, like the blog page; the dark-mode icon has no
 * ActivityPub counterpart, so the regular icon is sent.
 */
async function actorImages(
  c: Context<ApData>,
  blogId: string,
): Promise<[icon: Image | null, image: Image | null]> {
  const repo = repoOf(c.data);
  const [record, site] = await Promise.all([
    repo.getBlogAppearance(blogId),
    repo.getSiteSettings(),
  ]);
  if (!record || !site.allowBlogAppearanceOverride) return [null, null];
  const toImage = async (assetId: string | null): Promise<Image | null> => {
    if (!assetId) return null;
    const asset = await repo.getAsset(assetId);
    if (!asset || asset.blogId !== blogId || asset.status !== 'ready') return null;
    return new Image({
      url: new URL(`/media/${asset.r2Key}`, c.canonicalOrigin),
      mediaType: asset.mime,
    });
  };
  return Promise.all([toImage(record.iconAssetId), toImage(record.headerImageAssetId)]);
}

/** The published version of a post as an Article with a FEP-b2b8 preview Note. */
export async function buildArticle(c: Context<ApData>, entry: PublishedPost): Promise<Article> {
  const { post, revision, actor } = entry;
  const repo = repoOf(c.data);
  const id = articleUri(c, post.id);
  const attribution = c.getActorUri(actor.id);
  const url = postPageUrl(c, actor.handle, post.slug);
  const published = post.publishedAt ?? revision.publishedAt ?? revision.createdAt;
  const revised = revision.publishedAt ?? published;
  const updated = revised.getTime() > published.getTime() ? revised : null;
  const audience = { to: PUBLIC_COLLECTION, cc: c.getFollowersUri(actor.id) };

  // Diagrams drawn by plugins (inline SVG) do not survive remote sanitizers: link to the page.
  let content = replaceFenceBlocks(
    revision.html ?? '',
    `<p><a href="${escapeHtml(url.href)}">(図は記事のページで表示しています)</a></p>`,
  );
  const blog = await repo.getBlog(post.blogId);
  if (blog) {
    const display = await effectiveRevisionDisplay(repo, blog, post);
    if (compareRevisionDisplayLevels(display.level, 'history') >= 0) {
      content += `\n<p><a href="${escapeHtml(`${url.href}/revisions`)}">更新履歴</a></p>`;
    }
  }

  const preview = new Note({
    id: new URL(`${id.href}#preview`),
    attribution,
    content: [
      `<p><strong>${escapeHtml(revision.title)}</strong></p>`,
      revision.excerpt ? `<p>${escapeHtml(revision.excerpt)}</p>` : '',
      `<p><a href="${escapeHtml(url.href)}">${escapeHtml(url.href)}</a></p>`,
    ].join(''),
    url,
    published: instant(published),
    ...(updated && { updated: instant(updated) }),
    ...audience,
  });

  return new Article({
    id,
    attribution,
    name: revision.title,
    content,
    mediaType: 'text/html',
    summary: revision.excerpt,
    url,
    published: instant(published),
    ...(updated && { updated: instant(updated) }),
    preview,
    ...(actor.kind === 'org' && { audience: attribution }),
    ...audience,
  });
}

export async function buildCreate(c: Context<ApData>, entry: PublishedPost): Promise<Create> {
  const article = await buildArticle(c, entry);
  return new Create({
    id: new URL(`${article.id!.href}#create-${entry.revision.id}`),
    actor: c.getActorUri(entry.actor.id),
    object: article,
    published: article.published,
    to: PUBLIC_COLLECTION,
    cc: c.getFollowersUri(entry.actor.id),
  });
}

export async function buildUpdate(c: Context<ApData>, entry: PublishedPost): Promise<Update> {
  const article = await buildArticle(c, entry);
  return new Update({
    id: new URL(`${article.id!.href}#update-${entry.revision.id}`),
    actor: c.getActorUri(entry.actor.id),
    object: article,
    published: article.updated ?? article.published,
    to: PUBLIC_COLLECTION,
    cc: c.getFollowersUri(entry.actor.id),
  });
}

export function buildDelete(c: Context<ApData>, postId: string, actorId: string, at: Date): Delete {
  const id = articleUri(c, postId);
  return new Delete({
    id: new URL(`${id.href}#delete-${at.getTime()}`),
    actor: c.getActorUri(actorId),
    object: new Tombstone({ id, deleted: instant(at) }),
    to: PUBLIC_COLLECTION,
    cc: c.getFollowersUri(actorId),
  });
}

/**
 * The account behind a local actor was deleted (design §3.1): its followers drop the actor,
 * and with it whatever they kept of it. Mastodon expects the actor URI itself as the object.
 */
export function buildActorDelete(c: Context<ApData>, actorId: string, at: Date): Delete {
  const actor = c.getActorUri(actorId);
  return new Delete({
    id: new URL(`${actor.href}#delete-${at.getTime()}`),
    actor,
    object: actor,
    to: PUBLIC_COLLECTION,
    cc: c.getFollowersUri(actorId),
  });
}

/** What the actor URI of a deleted account answers (410 Gone). */
export function buildActorTombstone(c: Context<ApData>, actorId: string, at: Date): Tombstone {
  return new Tombstone({ id: c.getActorUri(actorId), deleted: instant(at) });
}

/**
 * Whether other servers may see the post: published and past its grace period. Until then the
 * post is only on the site (design §4); exposing it here would let a remote server fetch it
 * before the delivery that can no longer be taken back.
 */
export const isFederated = (post: PostRecord): boolean =>
  !post.deletedAt && post.publishedRevisionId !== null && post.federationState === 'delivered';

/** The current public version of a post, or null when it is not (yet) visible to federation. */
export async function loadPublishedPost(
  data: ApData,
  postId: string,
): Promise<PublishedPost | null> {
  const repo = repoOf(data);
  const post = await repo.getPost(postId);
  if (!post || !isFederated(post) || !post.publishedRevisionId) return null;
  const [revision, actor] = await Promise.all([
    repo.getRevision(post.publishedRevisionId),
    repo.getActor(post.ownerActorId),
  ]);
  return revision && actor ? { post, revision, actor } : null;
}
