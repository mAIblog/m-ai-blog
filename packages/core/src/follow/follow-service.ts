import type { ActorKind, Id } from '../domain.ts';
import { DomainError, forbidden, notFound } from '../errors.ts';
import type { FollowTarget } from '../hooks.ts';
import { NotificationService } from '../notifications/notification-service.ts';
import { matchesBlockRules, type BlockRule } from '../moderation/match.ts';
import type { FederationPort, RemoteFollower } from '../ports.ts';
import type { Principal } from '../principal.ts';
import type { ActorRecord, BlogRecord } from '../repository.ts';
import type { ServiceContext } from '../services/context.ts';
import { approversOf, getBlogAccess, requireSessionPrincipal } from '../services/permissions.ts';
import type { FollowRecord, FollowStatus, LocalFollower, RemoteActorRecord } from './repository.ts';

/** NodeInfo software.name of this software; peers with the same name get the extended features. */
export const SOFTWARE_NAME = 'maiblog';

export interface RemoteActorView {
  /** Id of the stored remote actor (block / report it by this id). */
  id: Id;
  uri: string;
  handle: string | null;
  host: string;
  displayName: string | null;
  /** Profile page to link to (the actor's `url`, or its URI when it has none). */
  url: string;
  type: string | null;
  softwareName: string | null;
  /** The remote server runs the same software (NodeInfo). */
  sameSoftware: boolean;
}

export type FollowingEntry =
  | {
      id: Id;
      kind: 'local';
      status: FollowStatus;
      createdAt: Date;
      blog: { id: Id; title: string; handle: string; displayName: string; actorKind: ActorKind };
    }
  | { id: Id; kind: 'remote'; status: FollowStatus; createdAt: Date; actor: RemoteActorView };

export interface TimelineItem {
  id: string;
  source: 'local' | 'remote';
  /** Create / Update / Announce for remote items; 'Create' for local posts. */
  activityType: string;
  title: string | null;
  url: string | null;
  summary: string | null;
  /** Remote HTML; sanitized when it was received, sanitize again before rendering. */
  contentHtml: string | null;
  publishedAt: Date | null;
  author: { name: string; handle: string | null; host: string | null };
  /** Remote items: the timeline row (report it by this id) and the actor that delivered it. */
  inboxItemId: Id | null;
  remoteActorId: Id | null;
}

export interface BlogFollowers {
  blog: { id: Id; title: string; handle: string };
  /** The viewer may approve / remove followers of this blog. */
  canManage: boolean;
  local: LocalFollower[];
  remote: Array<Omit<RemoteFollower, 'actor'> & { actor: RemoteActorView }>;
}

export interface FollowState {
  following: boolean;
  followId: Id | null;
  followerCount: number;
}

export type ParsedFollowTarget =
  | { kind: 'local'; handle: string }
  | { kind: 'remote'; query: string };

/**
 * Classifies user input: `handle`, `@handle`, `@user@host` or a URL. Anything on this
 * instance's own host is a local follow.
 */
export function parseFollowTarget(input: string, origin: string): ParsedFollowTarget {
  const value = input.trim();
  if (!value) throw new DomainError('validation', 'follow target is required');
  const own = new URL(origin);
  if (/^https?:\/\//i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new DomainError('validation', 'invalid URL');
    }
    if (url.host === own.host) {
      const match = /^\/@([^/@]+)/.exec(url.pathname);
      if (match?.[1]) return { kind: 'local', handle: match[1] };
    }
    return { kind: 'remote', query: url.toString() };
  }
  const bare = value.replace(/^acct:/i, '').replace(/^@/, '');
  const at = bare.indexOf('@');
  if (at === -1) return { kind: 'local', handle: bare };
  const user = bare.slice(0, at);
  const host = bare.slice(at + 1).toLowerCase();
  if (!user || !host || /[\s/@]/.test(host)) {
    throw new DomainError('validation', 'expected @user@host or a URL');
  }
  if (host === own.host.toLowerCase()) return { kind: 'local', handle: user };
  return { kind: 'remote', query: `@${user}@${host}` };
}

export const toRemoteActorView = (actor: RemoteActorRecord): RemoteActorView => ({
  id: actor.id,
  uri: actor.uri,
  handle: actor.handle,
  host: actor.host,
  displayName: actor.displayName,
  url: actor.url ?? actor.uri,
  type: actor.type,
  softwareName: actor.softwareName,
  sameSoftware: actor.softwareName === SOFTWARE_NAME,
});

/** Follows of blogs (same instance: DB only; remote: through the federation port). */
export class FollowService {
  readonly #ctx: ServiceContext;
  readonly #notifications: NotificationService;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
    this.#notifications = new NotificationService(ctx);
  }

  get federationEnabled(): boolean {
    return this.#ctx.federation !== null;
  }

  #federation(): FederationPort {
    const federation = this.#ctx.federation;
    if (!federation) {
      throw new DomainError('invalid_state', 'federation is not enabled on this instance', {
        reason: 'federation_disabled',
      });
    }
    return federation;
  }

  /** Follows whatever the input names; see parseFollowTarget. */
  async follow(principal: Principal, input: string, origin: string): Promise<FollowRecord> {
    const target = parseFollowTarget(input, origin);
    if (target.kind === 'remote') return this.followRemote(principal, target.query);
    const actor = await this.#ctx.repo.findActorByHandle(target.handle);
    const blog = actor ? await this.#ctx.repo.getBlogByActorId(actor.id) : null;
    if (!blog) throw notFound('blog');
    return this.followLocal(principal, blog.id);
  }

  async followLocal(principal: Principal, blogId: Id): Promise<FollowRecord> {
    requireSessionPrincipal(principal, 'follow');
    const { repo, hooks } = this.#ctx;
    const blog = await repo.getBlog(blogId);
    if (!blog) throw notFound('blog');
    const actor = await repo.getActor(blog.actorId);
    if (actor?.kind === 'user' && actor.userId === principal.userId) {
      throw new DomainError('validation', 'you cannot follow your own blog', {
        reason: 'self_follow',
      });
    }
    const target = { localBlogId: blog.id };
    const existing = await repo.findFollow(principal.userId, target);
    if (existing) return existing;
    let follow: FollowRecord;
    try {
      follow = await repo.insertFollow({
        followerUserId: principal.userId,
        localBlogId: blog.id,
        remoteActorId: null,
        status: 'accepted',
      });
    } catch (error) {
      const raced = await repo.findFollow(principal.userId, target);
      if (raced) return raced;
      throw error;
    }
    await this.#notifyFollow(principal.userId, blog);
    await hooks.emit('follow:afterCreate', { follow, target: { kind: 'local', blog } });
    return follow;
  }

  async followRemote(principal: Principal, query: string): Promise<FollowRecord> {
    requireSessionPrincipal(principal, 'follow');
    const { repo, hooks } = this.#ctx;
    const federation = this.#federation();
    const follower = await this.#requireOwnActor(principal.userId);
    const remote = await federation.resolveActor(query);
    if (matchesBlockRules(remote.uri, await this.#blockRules(principal.userId))) {
      throw new DomainError('forbidden', 'unblock this account or server before following it', {
        reason: 'blocked',
      });
    }
    const target = { remoteActorId: remote.id };
    const existing = await repo.findFollow(principal.userId, target);
    if (existing) return existing;
    let follow: FollowRecord;
    try {
      follow = await repo.insertFollow({
        followerUserId: principal.userId,
        localBlogId: null,
        remoteActorId: remote.id,
        status: 'pending',
      });
    } catch (error) {
      const raced = await repo.findFollow(principal.userId, target);
      if (raced) return raced;
      throw error;
    }
    try {
      const sent = await federation.sendFollow({ follower, target: remote, followId: follow.id });
      // The Accept may already have arrived; only the activity URI is written here.
      follow = (await repo.updateFollow(follow.id, { activityUri: sent.activityUri })) ?? follow;
    } catch (error) {
      await repo.deleteFollow(follow.id);
      if (error instanceof DomainError) throw error;
      console.error('follow delivery failed', error);
      throw new DomainError('invalid_state', 'could not deliver the follow request', {
        reason: 'delivery_failed',
      });
    }
    await hooks.emit('follow:afterCreate', { follow, target: { kind: 'remote', actor: remote } });
    return follow;
  }

  async unfollow(principal: Principal, followId: Id): Promise<void> {
    requireSessionPrincipal(principal, 'unfollow');
    const { repo, hooks } = this.#ctx;
    const follow = await repo.getFollow(followId);
    if (!follow) throw notFound('follow');
    if (follow.followerUserId !== principal.userId) throw forbidden();
    let target: FollowTarget | null = null;
    if (follow.localBlogId) {
      const blog = await repo.getBlog(follow.localBlogId);
      if (blog) target = { kind: 'local', blog };
    } else if (follow.remoteActorId) {
      const remote = await repo.getRemoteActor(follow.remoteActorId);
      if (remote) {
        target = { kind: 'remote', actor: remote };
        const follower = await repo.findActorByUserId(principal.userId);
        const federation = this.#ctx.federation;
        if (follower && federation) {
          try {
            await federation.sendUnfollow({
              follower,
              target: remote,
              activityUri: follow.activityUri,
            });
          } catch (error) {
            // The local state is what the user asked for; the remote side may lag.
            console.error('undo follow delivery failed', error);
          }
        }
        await repo.deleteInboxItemsOfActor(principal.userId, remote.id);
      }
    }
    await repo.deleteFollow(follow.id);
    if (target) await hooks.emit('follow:afterDelete', { follow, target });
  }

  async unfollowLocal(principal: Principal, blogId: Id): Promise<void> {
    const follow = await this.#ctx.repo.findFollow(principal.userId, { localBlogId: blogId });
    if (follow) await this.unfollow(principal, follow.id);
  }

  async listFollowing(principal: Principal): Promise<FollowingEntry[]> {
    const { repo } = this.#ctx;
    const follows = await repo.listFollowsByUser(principal.userId);
    const remotes = new Map(
      (
        await repo.getRemoteActors(
          follows.flatMap((f) => (f.remoteActorId ? [f.remoteActorId] : [])),
        )
      ).map((r) => [r.id, r]),
    );
    const entries: FollowingEntry[] = [];
    for (const follow of follows) {
      const base = { id: follow.id, status: follow.status, createdAt: follow.createdAt };
      if (follow.localBlogId) {
        const blog = await repo.getBlog(follow.localBlogId);
        const actor = blog ? await repo.getActor(blog.actorId) : null;
        if (!blog || !actor) continue;
        entries.push({
          ...base,
          kind: 'local',
          blog: {
            id: blog.id,
            title: blog.title,
            handle: actor.handle,
            displayName: actor.displayName,
            actorKind: actor.kind,
          },
        });
      } else if (follow.remoteActorId) {
        const remote = remotes.get(follow.remoteActorId);
        if (remote) entries.push({ ...base, kind: 'remote', actor: toRemoteActorView(remote) });
      }
    }
    return entries;
  }

  /** New posts of everything the user follows: local posts plus received remote objects. */
  async timeline(principal: Principal, options: { limit?: number } = {}): Promise<TimelineItem[]> {
    const { repo } = this.#ctx;
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
    const follows = await repo.listFollowsByUser(principal.userId);
    const blogIds = follows.flatMap((f) => (f.localBlogId ? [f.localBlogId] : []));
    const rules = await this.#blockRules(principal.userId);
    // Items of blocked accounts / servers are left out; read a little more to make up for them.
    const [entries, received] = await Promise.all([
      repo.listPublishedEntriesForBlogs(blogIds, limit),
      repo.listInboxItems(principal.userId, rules.length > 0 ? Math.min(limit * 2, 200) : limit),
    ]);
    const remotes = new Map(
      (
        await repo.getRemoteActors([
          ...new Set(received.flatMap((i) => (i.remoteActorId ? [i.remoteActorId] : []))),
        ])
      ).map((r) => [r.id, r]),
    );
    const inbox = received.filter((item) => {
      if (rules.length === 0) return true;
      const deliverer = item.remoteActorId ? remotes.get(item.remoteActorId) : undefined;
      return ![item.authorUri, deliverer?.uri, item.objectUri].some(
        (uri) => uri && matchesBlockRules(uri, rules),
      );
    });
    const items: Array<TimelineItem & { sortKey: number }> = [];
    for (const entry of entries) {
      const publishedAt = entry.post.publishedAt ?? entry.revision.publishedAt;
      items.push({
        id: `post:${entry.post.id}`,
        source: 'local',
        activityType:
          entry.revision.publishedAt &&
          entry.post.publishedAt &&
          entry.revision.publishedAt.getTime() > entry.post.publishedAt.getTime()
            ? 'Update'
            : 'Create',
        title: entry.revision.title,
        url: `/@${entry.actor.handle}/${entry.post.slug}`,
        summary: entry.revision.excerpt,
        contentHtml: null,
        publishedAt,
        author: { name: entry.actor.displayName, handle: entry.actor.handle, host: null },
        inboxItemId: null,
        remoteActorId: null,
        sortKey: (publishedAt ?? entry.post.createdAt).getTime(),
      });
    }
    for (const item of inbox) {
      const remote = item.remoteActorId ? remotes.get(item.remoteActorId) : undefined;
      items.push({
        id: `inbox:${item.id}`,
        source: 'remote',
        activityType: item.activityType,
        title: item.title,
        url: item.url ?? item.objectUri,
        summary: item.summary,
        contentHtml: item.contentHtml,
        publishedAt: item.publishedAt ?? item.receivedAt,
        author: {
          name: remote?.displayName ?? remote?.handle ?? remote?.uri ?? 'unknown',
          handle: remote?.handle ?? null,
          host: remote?.host ?? null,
        },
        inboxItemId: item.id,
        remoteActorId: item.remoteActorId,
        sortKey: (item.publishedAt ?? item.receivedAt).getTime(),
      });
    }
    return items
      .toSorted((a, b) => b.sortKey - a.sortKey)
      .slice(0, limit)
      .map(({ sortKey: _sortKey, ...item }) => item);
  }

  /** Followers of every blog the user owns or is a member of. */
  async listFollowers(principal: Principal): Promise<BlogFollowers[]> {
    const { repo, federation } = this.#ctx;
    const actorIds: Id[] = [];
    const own = await repo.findActorByUserId(principal.userId);
    if (own) actorIds.push(own.id);
    for (const membership of await repo.listOrgMemberships(principal.userId)) {
      actorIds.push(membership.orgActorId);
    }
    const blogs = await repo.listBlogsByActorIds(actorIds);
    const actors = new Map((await repo.getActors(actorIds)).map((a) => [a.id, a]));
    const result: BlogFollowers[] = [];
    for (const blog of blogs) {
      const actor = actors.get(blog.actorId);
      if (!actor) continue;
      const access = await getBlogAccess(repo, blog, principal.userId);
      const [local, remote] = await Promise.all([
        repo.listLocalFollowers(blog.id, 200),
        federation ? federation.listFollowers(actor.id, { limit: 200 }) : Promise.resolve([]),
      ]);
      result.push({
        blog: { id: blog.id, title: blog.title, handle: actor.handle },
        canManage: access.capabilities.has('manage'),
        local,
        remote: remote.map((r) => ({ ...r, actor: toRemoteActorView(r.actor) })),
      });
    }
    return result;
  }

  /** Follow button state of a blog page; userId null for signed-out visitors. */
  async followState(userId: Id | null, blogId: Id): Promise<FollowState> {
    const { repo, federation } = this.#ctx;
    const blog = await repo.getBlog(blogId);
    if (!blog) throw notFound('blog');
    const [follow, localCount, remoteCount] = await Promise.all([
      userId ? repo.findFollow(userId, { localBlogId: blogId }) : Promise.resolve(null),
      repo.countLocalFollowers(blogId),
      federation ? federation.countFollowers(blog.actorId).catch(() => 0) : Promise.resolve(0),
    ]);
    return {
      following: follow !== null,
      followId: follow?.id ?? null,
      followerCount: localCount + remoteCount,
    };
  }

  /** The user's own blocks and the servers the instance suspended (design §7.6). */
  async #blockRules(userId: Id): Promise<BlockRule[]> {
    const { repo } = this.#ctx;
    const [own, instance] = await Promise.all([
      repo.listUserBlocks(userId),
      repo.listDomainBlocks(),
    ]);
    return [
      ...own.map((b) => ({ kind: b.kind, value: b.value })),
      ...instance.map((b) => ({ kind: 'domain' as const, value: b.domain })),
    ];
  }

  async #requireOwnActor(userId: Id): Promise<ActorRecord> {
    const actor = await this.#ctx.repo.findActorByUserId(userId);
    if (!actor) {
      throw new DomainError(
        'invalid_state',
        'create your blog (handle) first: remote follows are sent from your own actor',
        { reason: 'actor_required' },
      );
    }
    return actor;
  }

  async #notifyFollow(followerUserId: Id, blog: BlogRecord): Promise<void> {
    try {
      const { repo } = this.#ctx;
      const [user, actor] = await Promise.all([
        repo.getUser(followerUserId),
        repo.findActorByUserId(followerUserId),
      ]);
      await this.#notifications.notify({
        userIds: await approversOf(repo, blog),
        kind: 'follow',
        actorUserId: followerUserId,
        blogId: blog.id,
        subjectType: 'blog',
        subjectId: blog.id,
        data: {
          followerName: user?.name ?? null,
          followerHandle: actor?.handle ?? null,
          blogTitle: blog.title,
        },
      });
    } catch (error) {
      console.error('follow notification failed', error);
    }
  }
}
