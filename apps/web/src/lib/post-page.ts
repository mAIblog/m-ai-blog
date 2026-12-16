import {
  compareRevisionDisplayLevels,
  type PublicPost,
  type RevisionDisplayLevel,
  type Services,
} from '@m-ai-blog/core';
import { postOgImage } from '@m-ai-blog/server';
import { cache } from 'react';
import { getServices, orNull, serverEnv } from './site-server.ts';

/** One published language version, as linked from a post page. */
export interface LanguageVersion {
  locale: string;
  /** Path of the version: the source's slug, plus ?lang= for translations. */
  path: string;
  source: boolean;
  current: boolean;
}

const languageName = (locale: string): string => {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(locale) ?? locale;
  } catch {
    return locale;
  }
};

export const languageLabel = (locale: string): string => `${languageName(locale)} (${locale})`;

/**
 * Published language versions of a post (i18n plugin). Translations are addressed as
 * /@handle/<source slug>?lang=<locale>; without a published source, by their own slug.
 */
async function languageVersions(
  services: Services,
  handle: string,
  postId: string,
): Promise<Array<Omit<LanguageVersion, 'current'> & { postId: string; slug: string }>> {
  const port = services.context.translations;
  if (!port) return [];
  const versions = await port.versionsOf(postId).catch((error: unknown) => {
    console.error('translations lookup failed', error);
    return [];
  });
  const posts = await Promise.all(versions.map((v) => services.context.repo.getPost(v.postId)));
  const published = versions.flatMap((version, i) => {
    const post = posts[i];
    return post && !post.deletedAt && post.publishedRevisionId
      ? [{ ...version, slug: post.slug }]
      : [];
  });
  if (published.length < 2) return [];
  const source = published.find((v) => v.source);
  return published.map((v) => ({
    postId: v.postId,
    slug: v.slug,
    locale: v.locale,
    source: v.source,
    path:
      source && !v.source
        ? `/@${handle}/${source.slug}?lang=${encodeURIComponent(v.locale)}`
        : `/@${handle}/${v.slug}`,
  }));
}

async function loadPublicPostUncached(handle: string, slug: string, lang?: string | null) {
  const services = getServices();
  const requested = await orNull(() => services.public.getPost(handle, slug));
  if (!requested) return null;
  const versions = await languageVersions(services, handle, requested.id);
  const wanted = lang
    ? versions.find((v) => v.locale.toLowerCase() === lang.toLowerCase())
    : undefined;
  const post =
    (wanted && wanted.postId !== requested.id
      ? await orNull(() => services.public.getPost(handle, wanted.slug))
      : null) ?? requested;
  const languages: LanguageVersion[] = versions.map(({ locale, path, source, postId }) => ({
    locale,
    path,
    source,
    current: postId === post.id,
  }));
  const record = await services.context.repo.getPost(post.id);
  const blogId = record?.blogId;
  const { federation } = services.context;
  const [appearance, reactions, contactOpen] = await Promise.all([
    blogId ? orNull(() => services.site.getBlogAppearance(blogId)) : null,
    // Likes and boosts from other servers; absent without a federation plugin.
    federation ? orNull(() => federation.countReactions(post.id)) : null,
    // The blog's contact form (/@handle/contact), linked under the article when it is open.
    blogId ? services.contact.isOpen({ kind: 'blog', blogId }) : false,
  ]);
  /** Path of the post's own og:image, or null to keep the site-wide one. */
  const ogImage = postOgImage(serverEnv(), post.id, record?.publishedRevisionId ?? null);
  return { post, appearance, reactions, languages, ogImage, contactOpen };
}

/** A published post and what its page shows; memoized per request (the root reads its language). */
export const loadPublicPost = cache(loadPublicPostUncached);

export const atLeast = (post: PublicPost, level: RevisionDisplayLevel): boolean =>
  compareRevisionDisplayLevels(post.revisionDisplay.level, level) >= 0;

/** True when the post was republished after the first publish. */
export function wasUpdated(post: PublicPost): boolean {
  const { updatedAt } = post.revisionDisplay;
  if (!updatedAt || !post.publishedAt) return false;
  return new Date(updatedAt).getTime() - new Date(post.publishedAt).getTime() > 60_000;
}
