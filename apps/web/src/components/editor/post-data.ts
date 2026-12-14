'use client';

import { api } from './api.ts';
import { useResource } from './hooks.ts';
import type { ActorJson, BlogJson, BlogRole, MyBlogJson, PostWithRevisionJson } from './types.ts';

export interface PostData extends PostWithRevisionJson {
  actor: ActorJson;
  role: BlogRole | null;
}

export const APPROVER_ROLES: ReadonlySet<BlogRole> = new Set(['owner', 'admin', 'editor']);

export async function loadPostData(postId: string): Promise<PostData> {
  const head = await api<PostWithRevisionJson>(`/api/posts/${encodeURIComponent(postId)}`);
  const [blog, mine] = await Promise.all([
    api<{ blog: BlogJson; actor: ActorJson }>(`/api/blogs/${head.post.blogId}`),
    api<{ blogs: MyBlogJson[] }>('/api/blogs'),
  ]);
  const role = mine.blogs.find((b) => b.blog.id === head.post.blogId)?.role ?? null;
  return { ...head, actor: blog.actor, role };
}

export const usePostData = (postId: string) =>
  useResource(`post:${postId}`, () => loadPostData(postId));
