import type { Id, OrgRole } from '../domain.ts';
import { DomainError, forbidden, notFound } from '../errors.ts';
import type { Principal } from '../principal.ts';
import type { BlogRecord, PostRecord, Repository } from '../repository.ts';
import type { ServiceContext } from './context.ts';

export type BlogCapability = 'read_drafts' | 'write' | 'approve' | 'manage';

export type BlogRole = 'owner' | OrgRole;

export interface BlogAccess {
  role: BlogRole | null;
  capabilities: ReadonlySet<BlogCapability>;
}

const ROLE_CAPABILITIES: Record<BlogRole, BlogCapability[]> = {
  owner: ['read_drafts', 'write', 'approve', 'manage'],
  admin: ['read_drafts', 'write', 'approve', 'manage'],
  editor: ['read_drafts', 'write', 'approve'],
  author: ['read_drafts', 'write'],
};

const NO_ACCESS: BlogAccess = { role: null, capabilities: new Set() };

/** Blog owner is the user behind a user actor, or a member of the org actor. */
export async function getBlogAccess(
  repo: Repository,
  blog: BlogRecord,
  userId: Id | null,
): Promise<BlogAccess> {
  if (!userId) return NO_ACCESS;
  const actor = await repo.getActor(blog.actorId);
  if (!actor) return NO_ACCESS;
  let role: BlogRole | null = null;
  if (actor.kind === 'user') {
    role = actor.userId === userId ? 'owner' : null;
  } else {
    role = await repo.getOrgRole(actor.id, userId);
  }
  return role ? { role, capabilities: new Set(ROLE_CAPABILITIES[role]) } : NO_ACCESS;
}

/** Users who may approve posts of the blog: the owner of a user blog, or org owners/admins/editors. */
export async function approversOf(repo: Repository, blog: BlogRecord): Promise<Id[]> {
  const actor = await repo.getActor(blog.actorId);
  if (!actor) return [];
  if (actor.kind === 'user') return actor.userId ? [actor.userId] : [];
  const members = await repo.listOrgMembers(actor.id);
  return members.filter((m) => ROLE_CAPABILITIES[m.role].includes('approve')).map((m) => m.userId);
}

export async function loadBlog(repo: Repository, blogId: Id): Promise<BlogRecord> {
  const blog = await repo.getBlog(blogId);
  if (!blog) throw notFound('blog');
  return blog;
}

export async function requireBlogCapability(
  repo: Repository,
  blog: BlogRecord,
  principal: Principal,
  capability: BlogCapability,
): Promise<BlogAccess> {
  const access = await getBlogAccess(repo, blog, principal.userId);
  if (!access.capabilities.has(capability)) {
    throw forbidden(`missing capability: ${capability}`);
  }
  return access;
}

/** Org authors may only edit posts they authored. */
export function assertCanWritePost(
  access: BlogAccess,
  post: PostRecord,
  principal: Principal,
): void {
  if (!access.capabilities.has('write')) throw forbidden('missing capability: write');
  if (access.role === 'author' && post.authorUserId !== principal.userId) {
    throw forbidden('authors can only edit their own posts');
  }
}

export async function requireInstanceAdmin(repo: Repository, principal: Principal): Promise<void> {
  const user = await repo.getUser(principal.userId);
  if (!user || user.role !== 'admin' || user.status !== 'active') {
    throw forbidden('instance admin required');
  }
}

export function requireSessionPrincipal(principal: Principal, action: string): void {
  if (principal.via !== 'session') {
    throw new DomainError('forbidden', `${action} requires a web session`, {
      reason: 'session_required',
    });
  }
}

/**
 * Actions that reach beyond the user's own drafts (approving a post for publication, inviting
 * people) need a confirmed email address once the instance sends email (config
 * requireVerifiedEmail). Signing in and writing do not.
 */
export async function requireVerifiedEmail(
  ctx: Pick<ServiceContext, 'repo' | 'config'>,
  userId: Id,
  action: string,
): Promise<void> {
  if (!ctx.config.requireVerifiedEmail) return;
  const user = await ctx.repo.getUserDetail(userId);
  if (!user?.emailVerified) {
    throw new DomainError('forbidden', `verify your email address before ${action}`, {
      reason: 'email_unverified',
    });
  }
}
