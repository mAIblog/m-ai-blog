import type { Id, OrgRole } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import type { Principal } from '../principal.ts';
import type {
  ActorRecord,
  AssetRecord,
  BlogRecord,
  PostRecord,
  RevisionRecord,
} from '../repository.ts';
import { isValidHandle } from '../util.ts';
import { audit } from './audit.ts';
import type { ServiceContext } from './context.ts';
import { getBlogAccess, requireBlogCapability, type BlogRole } from './permissions.ts';

export interface CreateBlogInput {
  handle: string;
  displayName: string;
  title: string;
  description?: string | null;
  summary?: string | null;
}

export interface BlogWithActor {
  blog: BlogRecord;
  actor: ActorRecord;
}

export interface MyBlog extends BlogWithActor {
  role: BlogRole;
}

export interface BlogExport extends BlogWithActor {
  /** Every post that is not deleted, with its latest and its published revision. */
  posts: Array<{ post: PostRecord; head: RevisionRecord | null; published: RevisionRecord | null }>;
  /** Uploaded images that finished uploading. */
  assets: AssetRecord[];
}

const EXPORT_PAGE = 100;

const assertHandle = (handle: string): void => {
  if (!isValidHandle(handle)) {
    throw new DomainError('validation', 'invalid handle', { field: 'handle' });
  }
};

export class BlogService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  /** Creates the personal actor + blog of the principal (one per user). */
  async createUserBlog(principal: Principal, input: CreateBlogInput): Promise<BlogWithActor> {
    const { repo } = this.#ctx;
    assertHandle(input.handle);
    if (await repo.findActorByUserId(principal.userId)) {
      throw new DomainError('conflict', 'user already has a blog', { reason: 'blog_exists' });
    }
    const actor = await repo.createActor({
      kind: 'user',
      handle: input.handle,
      displayName: input.displayName,
      summary: input.summary ?? null,
      userId: principal.userId,
    });
    const blog = await repo.createBlog({
      actorId: actor.id,
      title: input.title,
      description: input.description ?? null,
    });
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'blog.create',
      targetType: 'blog',
      targetId: blog.id,
    });
    return { blog, actor };
  }

  /** Creates an org actor + blog; the creator becomes the org owner. */
  async createOrgBlog(principal: Principal, input: CreateBlogInput): Promise<BlogWithActor> {
    const { repo } = this.#ctx;
    assertHandle(input.handle);
    const actor = await repo.createActor({
      kind: 'org',
      handle: input.handle,
      displayName: input.displayName,
      summary: input.summary ?? null,
      userId: null,
    });
    await repo.createOrg({ actorId: actor.id, createdByUserId: principal.userId });
    await repo.addOrgMember({ orgActorId: actor.id, userId: principal.userId, role: 'owner' });
    const blog = await repo.createBlog({
      actorId: actor.id,
      title: input.title,
      description: input.description ?? null,
    });
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'blog.create_org',
      targetType: 'blog',
      targetId: blog.id,
    });
    return { blog, actor };
  }

  async addOrgMember(
    principal: Principal,
    blogId: Id,
    input: { userId?: Id; email?: string; role: OrgRole },
  ): Promise<{ userId: Id }> {
    const { repo } = this.#ctx;
    const { blog, actor } = await this.getBlog(blogId);
    if (actor.kind !== 'org') throw new DomainError('invalid_state', 'not an org blog');
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('manage')) throw new DomainError('forbidden', 'manage required');
    if (input.role === 'owner' && access.role !== 'owner') {
      throw new DomainError('forbidden', 'only owners can add owners');
    }
    const user = input.userId
      ? await repo.getUser(input.userId)
      : input.email
        ? await repo.findUserByEmail(input.email)
        : null;
    if (!user) throw notFound('user');
    await repo.addOrgMember({ orgActorId: actor.id, userId: user.id, role: input.role });
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'org.add_member',
      targetType: 'user',
      targetId: user.id,
      metadata: { role: input.role },
    });
    return { userId: user.id };
  }

  /**
   * Everything needed to take a blog elsewhere (design §3.1, offered before an account is
   * deleted): drafts included, so it needs the manage capability (the owner, org owners/admins).
   */
  async exportBlog(principal: Principal, blogId: Id): Promise<BlogExport> {
    const { repo } = this.#ctx;
    const { blog, actor } = await this.getBlog(blogId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.role) throw notFound('blog');
    await requireBlogCapability(repo, blog, principal, 'manage');
    const posts: BlogExport['posts'] = [];
    for (let offset = 0; ; offset += EXPORT_PAGE) {
      const page = await repo.listPosts({
        blogId: blog.id,
        visibility: 'all',
        limit: EXPORT_PAGE,
        offset,
      });
      const ids = page.flatMap((p) => [p.headRevisionId, p.publishedRevisionId]);
      const revisions = await repo.getRevisions(
        [...new Set(ids)].filter((id): id is Id => id !== null),
      );
      const byId = new Map(revisions.map((r) => [r.id, r]));
      for (const post of page) {
        posts.push({
          post,
          head: (post.headRevisionId && byId.get(post.headRevisionId)) || null,
          published: (post.publishedRevisionId && byId.get(post.publishedRevisionId)) || null,
        });
      }
      if (page.length < EXPORT_PAGE) break;
    }
    const assets = (await repo.listAssets(blog.id)).filter((a) => a.status === 'ready');
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'blog.export',
      targetType: 'blog',
      targetId: blog.id,
      metadata: { posts: posts.length, assets: assets.length },
    });
    return { blog, actor, posts, assets };
  }

  async getBlog(blogId: Id): Promise<BlogWithActor> {
    const { repo } = this.#ctx;
    const blog = await repo.getBlog(blogId);
    if (!blog) throw notFound('blog');
    const actor = await repo.getActor(blog.actorId);
    if (!actor) throw notFound('actor');
    return { blog, actor };
  }

  async getBlogByHandle(handle: string): Promise<BlogWithActor> {
    const { repo } = this.#ctx;
    const actor = await repo.findActorByHandle(handle);
    if (!actor) throw notFound('blog');
    const blog = await repo.getBlogByActorId(actor.id);
    if (!blog) throw notFound('blog');
    return { blog, actor };
  }

  /** Blogs the principal can write to: their own plus org memberships. */
  async listMyBlogs(principal: Principal): Promise<MyBlog[]> {
    const { repo } = this.#ctx;
    const own = await repo.findActorByUserId(principal.userId);
    const memberships = await repo.listOrgMemberships(principal.userId);
    const roleByActor = new Map<Id, BlogRole>(memberships.map((m) => [m.orgActorId, m.role]));
    if (own) roleByActor.set(own.id, 'owner');
    const actorIds = [...roleByActor.keys()];
    const [blogs, actors] = await Promise.all([
      repo.listBlogsByActorIds(actorIds),
      repo.getActors(actorIds),
    ]);
    const actorById = new Map(actors.map((a) => [a.id, a]));
    return blogs.flatMap((blog) => {
      const actor = actorById.get(blog.actorId);
      const role = roleByActor.get(blog.actorId);
      return actor && role ? [{ blog, actor, role }] : [];
    });
  }
}
