import {
  compareRevisionDisplayLevels,
  type PublicPost,
  type RevisionDisplayLevel,
} from '@m-ai-blog/core';
import { getServices, orNull } from './site-server.ts';

export async function loadPublicPost(handle: string, slug: string) {
  const services = getServices();
  const post = await orNull(() => services.public.getPost(handle, slug));
  if (!post) return null;
  const blogId = (await services.context.repo.getPost(post.id))?.blogId;
  const { federation } = services.context;
  const [appearance, reactions] = await Promise.all([
    blogId ? orNull(() => services.site.getBlogAppearance(blogId)) : null,
    // Likes and boosts from other servers; absent without a federation plugin.
    federation ? orNull(() => federation.countReactions(post.id)) : null,
  ]);
  return { post, appearance, reactions };
}

export const atLeast = (post: PublicPost, level: RevisionDisplayLevel): boolean =>
  compareRevisionDisplayLevels(post.revisionDisplay.level, level) >= 0;

/** True when the post was republished after the first publish. */
export function wasUpdated(post: PublicPost): boolean {
  const { updatedAt } = post.revisionDisplay;
  if (!updatedAt || !post.publishedAt) return false;
  return new Date(updatedAt).getTime() - new Date(post.publishedAt).getTime() > 60_000;
}
