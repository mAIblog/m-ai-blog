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
  const appearance = blogId ? await orNull(() => services.site.getBlogAppearance(blogId)) : null;
  return { post, appearance };
}

export const atLeast = (post: PublicPost, level: RevisionDisplayLevel): boolean =>
  compareRevisionDisplayLevels(post.revisionDisplay.level, level) >= 0;

/** True when the post was republished after the first publish. */
export function wasUpdated(post: PublicPost): boolean {
  const { updatedAt } = post.revisionDisplay;
  if (!updatedAt || !post.publishedAt) return false;
  return new Date(updatedAt).getTime() - new Date(post.publishedAt).getTime() > 60_000;
}
