import { WorkersKvStore, WorkersMessageQueue } from '@fedify/cfworkers';
import {
  createFederationBuilder,
  MemoryKvStore,
  type Context,
  type Federation,
  type Message,
} from '@fedify/fedify';
import { Follow, isActor, Reject, Undo, type Actor, type Recipient } from '@fedify/vocab';
import {
  DomainError,
  MAIBLOG_VERSION,
  matchesBlockRules,
  type ActorRecord,
  type BlockRule,
  type FederationPort,
  type PostRecord,
  type RemoteActorRecord,
} from '@m-ai-blog/core';
import type { PluginContext, PluginQueueMessage } from '@m-ai-blog/plugin-sdk';
import { acceptOf, FOLLOW_PATH, registerFederation } from './federation.ts';
import {
  buildActorDelete,
  buildCreate,
  buildDelete,
  buildUpdate,
  loadPublishedPost,
} from './objects.ts';
import {
  instanceBlocker,
  isBlocked,
  isInstanceBlocked,
  recipientOf,
  saveRemoteActor,
} from './remote.ts';
import type { ApSettings } from './settings.ts';
import { ApStore, type FollowerWithActor } from './store.ts';
import { SyndicationService } from './syndication-service.ts';
import type { ApData } from './types.ts';

interface ApEnv {
  KV?: KVNamespace;
  FEDERATION_QUEUE?: Queue;
  FEDERATION_ALLOW_PRIVATE_ADDRESS?: string;
  /** Optional egress for signed delegated calls (a service binding, or an adapter's fetcher). */
  FEDERATION_EGRESS?: EgressFetcher;
}

/**
 * Port for outbound delegated calls. Workers use the global fetch, which cannot reach
 * private addresses; other adapters pass one that checks the connected IP (DNS rebinding).
 */
export interface EgressFetcher {
  fetch(input: Request, init?: RequestInit): Promise<Response>;
}

export const UPDATE_JOB = 'flush-update';
export const RETRACT_JOB = 'retract-actor';
/** Posts retracted per job run; the rest waits for the next run (queue message). */
export const RETRACT_BATCH = 20;

const builder = createFederationBuilder<ApData>();
registerFederation(builder);

const toRemoteRecord = (row: FollowerWithActor): RemoteActorRecord => ({
  id: row.remoteActorId,
  uri: row.uri,
  handle: row.handle,
  host: row.host,
  type: row.type,
  displayName: row.displayName,
  url: row.url,
  inboxUrl: row.inboxUrl,
  sharedInboxUrl: row.sharedInboxUrl,
  softwareName: row.softwareName,
  fetchedAt: row.fetchedAt === null ? null : new Date(row.fetchedAt),
});

/** The plugin bound to one environment: Fedify federation + the plugin's store. */
export class ApRuntime {
  readonly plugin: PluginContext<ApSettings>;
  readonly federation: Federation<ApData>;
  readonly data: ApData;
  /** Local development only: talk to private addresses and plain http peers. */
  readonly allowPrivateAddress: boolean;
  /** Sends signed delegated calls; see `EgressFetcher`. */
  readonly fetch: EgressFetcher['fetch'];
  readonly #queue: WorkersMessageQueue | null;
  #syndication: SyndicationService | null = null;

  constructor(
    plugin: PluginContext<ApSettings>,
    federation: Federation<ApData>,
    options: {
      allowPrivateAddress?: boolean;
      queue?: WorkersMessageQueue;
      egress?: EgressFetcher;
    } = {},
  ) {
    this.plugin = plugin;
    this.federation = federation;
    this.allowPrivateAddress = options.allowPrivateAddress ?? false;
    const { egress } = options;
    this.fetch = egress
      ? (input, init) => egress.fetch(input, init)
      : (input, init) => fetch(input, init);
    this.data = {
      plugin,
      store: new ApStore(plugin.db),
      allowPrivateAddress: this.allowPrivateAddress,
    };
    this.#queue = options.queue ?? null;
  }

  get store(): ApStore {
    return this.data.store;
  }

  /** Cross-server org publishing and delegated editing (design §7.1 - §7.3). */
  get syndication(): SyndicationService {
    this.#syndication ??= new SyndicationService(this);
    return this.#syndication;
  }

  /** Context for work outside a request (hooks, jobs); needs the canonical origin. */
  context(): Context<ApData> {
    if (!this.plugin.origin) {
      throw new DomainError(
        'invalid_state',
        'federation needs the public origin of the instance (BETTER_AUTH_URL)',
        { reason: 'origin_required' },
      );
    }
    return withoutBlockedRecipients(
      this.federation.createContext(new URL(this.plugin.origin), this.data),
      this.data,
    );
  }

  /**
   * Removes followers that fall under a block (design §7.6). A user's / blog's block tells the
   * removed follower with a Reject of its Follow; a suspended server is told nothing.
   */
  async removeFollowersMatching(
    localActorId: string | null,
    matches: (uri: URL) => boolean,
    options: { notify: boolean; hostHint?: string },
  ): Promise<number> {
    const rows = localActorId
      ? await this.store.listFollowers(localActorId)
      : await this.store.listFollowersOnHost(options.hostHint ?? '');
    const removed = rows.filter((row) => {
      try {
        return matches(new URL(row.uri));
      } catch {
        return false;
      }
    });
    for (const row of removed) {
      await this.store.deleteFollower(row.id);
      if (!options.notify) continue;
      try {
        const c = this.context();
        const local = c.getActorUri(row.actorId);
        await c.sendActivity(
          { identifier: row.actorId },
          recipientOf(row),
          new Reject({
            id: new URL(`/ap/rejects/${crypto.randomUUID()}`, c.canonicalOrigin),
            actor: local,
            object: new Follow({
              id: row.followUri ? new URL(row.followUri) : null,
              actor: new URL(row.uri),
              object: local,
            }),
            to: new URL(row.uri),
          }),
        );
      } catch (error) {
        console.warn('reject of a blocked follower failed', row.uri, error);
      }
    }
    return removed.length;
  }

  /** FederationPort.removeBlockedFollowers: a user's block, or a server the instance suspended. */
  async removeBlockedFollowers(input: {
    localActorId: string | null;
    rule: BlockRule;
  }): Promise<number> {
    const { localActorId, rule } = input;
    let hostHint = rule.value;
    if (rule.kind === 'actor') {
      try {
        hostHint = new URL(rule.value).hostname;
      } catch {
        return 0;
      }
    }
    return this.removeFollowersMatching(localActorId, (uri) => matchesBlockRules(uri, [rule]), {
      notify: localActorId !== null,
      hostHint,
    });
  }

  // ---- outgoing: posts ----

  async publish(post: PostRecord): Promise<void> {
    const entry = await loadPublishedPost(this.data, post.id);
    if (!entry) return;
    const c = this.context();
    await this.store.clearPendingUpdate(post.id);
    await c.sendActivity({ identifier: entry.actor.id }, 'followers', await buildCreate(c, entry), {
      preferSharedInbox: true,
    });
  }

  /** Debounced: several updates within the window are delivered once, with the last version. */
  async scheduleUpdate(post: PostRecord, revisionId: string): Promise<void> {
    const { updateDebounceSeconds } = await this.plugin.settings();
    const now = this.plugin.services.context.clock.now().getTime();
    await this.store.setPendingUpdate(post.id, revisionId, now + updateDebounceSeconds * 1000);
    if (updateDebounceSeconds === 0) {
      await this.flushUpdate(post.id);
      return;
    }
    await this.plugin.jobs.enqueue(
      UPDATE_JOB,
      { postId: post.id },
      { delaySeconds: updateDebounceSeconds },
    );
  }

  /** Sends the pending Update once its window has passed; earlier jobs of the same post no-op. */
  async flushUpdate(postId: string): Promise<'sent' | 'waiting' | 'nothing'> {
    const pending = await this.store.getPendingUpdate(postId);
    if (!pending) return 'nothing';
    const now = this.plugin.services.context.clock.now().getTime();
    // A newer update moved the deadline: its own job delivers.
    if (pending.dueAt - now > 1000) return 'waiting';
    if (!(await this.store.takePendingUpdate(postId, pending.dueAt))) return 'nothing';
    const entry = await loadPublishedPost(this.data, postId);
    if (!entry) return 'nothing';
    const c = this.context();
    const update = await buildUpdate(c, entry);
    await c.sendActivity({ identifier: entry.actor.id }, 'followers', update, {
      preferSharedInbox: true,
    });
    // Orgs that list the post (or still decide on it) keep their copy current (design §7.1).
    const orgs = await this.syndication.placementRecipients(postId, ['pending', 'accepted']);
    if (orgs.length > 0) await c.sendActivity({ identifier: entry.actor.id }, orgs, update);
    return 'sent';
  }

  async remove(post: PostRecord): Promise<void> {
    await this.#retractPost(post.id, post.ownerActorId);
  }

  async #retractPost(postId: string, actorId: string): Promise<void> {
    await this.store.clearPendingUpdate(postId);
    const c = this.context();
    const at = this.plugin.services.context.clock.now();
    const del = buildDelete(c, postId, actorId, at);
    await c.sendActivity({ identifier: actorId }, 'followers', del, {
      preferSharedInbox: true,
    });
    // Orgs that list the post take it down with the original.
    const orgs = await this.syndication.placementRecipients(postId, ['pending', 'accepted']);
    if (orgs.length > 0) await c.sendActivity({ identifier: actorId }, orgs, del);
    await this.syndication.closePlacements(postId);
  }

  // ---- account deletion (design §3.1) ----

  /**
   * A blog was deleted with its account. The actor answers 410 Gone from now on; its delivered
   * posts and then the actor itself are retracted (Delete) by queued jobs, signed with the keys
   * the plugin keeps until the last activity has been handed to Fedify.
   */
  async retractActor(actorId: string, postIds: string[]): Promise<void> {
    const now = this.plugin.services.context.clock.now().getTime();
    await this.store.recordDeletedActor(actorId, postIds, now);
    await this.plugin.jobs.enqueue(RETRACT_JOB, { actorId });
  }

  /** One run of the retraction: a batch of post Deletes, or the actor's Delete at the end. */
  async continueRetraction(actorId: string): Promise<'more' | 'done' | 'nothing'> {
    if (!(await this.store.getDeletedActor(actorId))) return 'nothing';
    const postIds = await this.store.listRetractions(actorId, RETRACT_BATCH);
    for (const postId of postIds) {
      await this.#retractPost(postId, actorId);
      await this.store.deleteReactions(postId);
      await this.store.deletePlacements(postId);
      await this.store.deleteRetraction(actorId, postId);
    }
    if (postIds.length === RETRACT_BATCH) {
      await this.plugin.jobs.enqueue(RETRACT_JOB, { actorId });
      return 'more';
    }
    const c = this.context();
    const del = buildActorDelete(c, actorId, this.plugin.services.context.clock.now());
    await c.sendActivity({ identifier: actorId }, 'followers', del, { preferSharedInbox: true });
    // Queued deliveries carry their own copy of the signing keys, so they can go now.
    await this.store.purgeActor(actorId);
    return 'done';
  }

  // ---- followers of local actors ----

  async approveFollower(followerId: string): Promise<void> {
    const follower = await this.store.getFollower(followerId);
    if (!follower) throw new DomainError('not_found', 'follower not found');
    if (follower.status === 'accepted') return;
    if (await isBlocked(this.data, new URL(follower.uri), follower.actorId)) {
      throw new DomainError('forbidden', 'this account or server is blocked', {
        reason: 'blocked',
      });
    }
    await this.store.setFollowerStatus(follower.id, 'accepted');
    const c = this.context();
    const local = c.getActorUri(follower.actorId);
    const follow = new Follow({
      id: follower.followUri ? new URL(follower.followUri) : null,
      actor: new URL(follower.uri),
      object: local,
    });
    await c.sendActivity(
      { identifier: follower.actorId },
      recipientOf(follower),
      acceptOf(c, local, follow),
    );
  }

  /** Rejects a pending request or removes an existing follower. */
  async removeFollower(followerId: string): Promise<void> {
    await this.store.deleteFollower(followerId);
  }

  // ---- FederationPort (follows sent by local users) ----

  async #lookupActor(c: Context<ApData>, query: string): Promise<Actor | null> {
    let object: unknown = null;
    try {
      object = await c.lookupObject(query);
    } catch (error) {
      console.warn('actor lookup failed', query, error);
    }
    if (!object && this.allowPrivateAddress) {
      // WebFinger is https-only; local peers (wrangler dev) speak plain http.
      const match = /^@?([^@\s]+)@([^@\s/]+)$/.exec(query);
      if (match) {
        try {
          const response = await fetch(
            `http://${match[2]}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${match[1]}@${match[2]}`)}`,
            { headers: { Accept: 'application/jrd+json' } },
          );
          const jrd = response.ok
            ? ((await response.json()) as { links?: Array<{ rel?: string; href?: string }> })
            : null;
          const self = jrd?.links?.find((link) => link.rel === 'self' && link.href)?.href;
          if (self) object = await c.lookupObject(self);
        } catch (error) {
          console.warn('http webfinger fallback failed', query, error);
        }
      }
    }
    return isActor(object) ? object : null;
  }

  port(): FederationPort {
    return {
      resolveActor: async (query) => {
        const c = this.context();
        // A suspended server is not even asked (WebFinger / actor fetch).
        const host = queryHost(query);
        if (host && (await isInstanceBlocked(this.data, new URL(`https://${host}/`)))) {
          throw new DomainError('forbidden', 'this host is blocked by the instance', {
            reason: 'instance_blocked',
          });
        }
        const actor = await this.#lookupActor(c, query);
        if (!actor?.id || !actor.inboxId) {
          throw new DomainError('not_found', 'could not find that account', {
            reason: 'actor_not_found',
          });
        }
        if (actor.id.origin === c.canonicalOrigin) {
          throw new DomainError('validation', 'that account lives on this instance', {
            reason: 'local_actor',
          });
        }
        if (await isBlocked(this.data, actor.id)) {
          throw new DomainError('forbidden', 'this host is blocked by the instance', {
            reason: 'instance_blocked',
          });
        }
        return saveRemoteActor(c, actor);
      },
      sendFollow: async ({ follower, target, followId }) => {
        const c = this.context();
        const id = new URL(`${FOLLOW_PATH}${followId}`, c.canonicalOrigin);
        await c.sendActivity(
          { identifier: follower.id },
          recipientOf(target),
          new Follow({
            id,
            actor: c.getActorUri(follower.id),
            object: new URL(target.uri),
            to: new URL(target.uri),
          }),
          // Sent inline so the user learns right away when the peer cannot be reached.
          { immediate: true },
        );
        return { activityUri: id.href };
      },
      sendUnfollow: async ({ follower, target, activityUri }) => {
        const c = this.context();
        const actor = c.getActorUri(follower.id);
        await c.sendActivity(
          { identifier: follower.id },
          recipientOf(target),
          new Undo({
            id: new URL(`/ap/undos/${crypto.randomUUID()}`, c.canonicalOrigin),
            actor,
            object: new Follow({
              id: activityUri ? new URL(activityUri) : null,
              actor,
              object: new URL(target.uri),
            }),
            to: new URL(target.uri),
          }),
        );
      },
      listFollowers: async (actorId, options) =>
        (await this.store.listFollowers(actorId, { limit: options?.limit ?? 200 })).map((row) => ({
          id: row.id,
          actor: toRemoteRecord(row),
          status: row.status,
          createdAt: new Date(row.createdAt),
        })),
      countFollowers: (actorId) => this.store.countFollowers(actorId),
      listSyndicatedArticles: (orgActorId, options) =>
        this.syndication.listedArticles(orgActorId, options?.limit),
      getSyndicatedArticle: (orgActorId, id) => this.syndication.listedArticle(orgActorId, id),
      countReactions: async (postId) => {
        const [counts, emojis] = await Promise.all([
          this.store.countReactions(postId),
          this.store.countEmojiReactions(postId),
        ]);
        return { likes: counts.like, announces: counts.announce, emojis };
      },
      removeBlockedFollowers: (input) => this.removeBlockedFollowers(input),
    };
  }

  // ---- queue ----

  async processQueue(messages: readonly PluginQueueMessage[]): Promise<void> {
    for (const message of messages) {
      // WorkersMessageQueue wraps what Fedify enqueued; processMessage() unwraps it.
      const task = this.#queue
        ? await this.#queue.processMessage(message.body)
        : { shouldProcess: true as const, message: message.body, release: undefined };
      if (!task.shouldProcess) {
        message.retry();
        continue;
      }
      try {
        await this.federation.processQueuedTask(this.data, task.message as Message);
        message.ack();
      } catch (error) {
        console.error('federation task failed', error);
        message.retry();
      } finally {
        await task.release?.();
      }
    }
  }
}

/** Host of `@user@host` or of a URL; null when the query names neither. */
function queryHost(query: string): string | null {
  const value = query.trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      return new URL(value).host;
    } catch {
      return null;
    }
  }
  const match = /^@?[^@\s]+@([^@\s/]+)$/.exec(value);
  return match?.[1] ?? null;
}

const recipientUri = (recipient: Recipient): URL | null => recipient.id;

/**
 * Every delivery made outside an inbox listener goes through here: recipients on a suspended
 * server are dropped (design §7.6). 'followers' expands through the followers dispatcher, which
 * filters the same way.
 */
function withoutBlockedRecipients(c: Context<ApData>, data: ApData): Context<ApData> {
  const send = c.sendActivity.bind(c);
  const sendActivity = (async (
    sender: Parameters<typeof send>[0],
    recipients: Recipient | Recipient[] | 'followers',
    activity: Parameters<typeof send>[2],
    options?: Parameters<typeof send>[3],
  ) => {
    if (recipients === 'followers') return send(sender, recipients, activity, options as never);
    const blocked = await instanceBlocker(data);
    const list = (Array.isArray(recipients) ? recipients : [recipients]).filter((r) => {
      const uri = recipientUri(r);
      return !uri || !blocked(uri);
    });
    if (list.length === 0) return;
    return send(sender, list, activity, options as never);
  }) as Context<ApData>['sendActivity'];
  return new Proxy(c, {
    get(target, prop) {
      if (prop === 'sendActivity') return sendActivity;
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

const runtimes = new WeakMap<object, Promise<ApRuntime>>();

async function build(plugin: PluginContext<ApSettings>): Promise<ApRuntime> {
  const env = plugin.env as ApEnv;
  const allowPrivateAddress = env.FEDERATION_ALLOW_PRIVATE_ADDRESS === 'true';
  const queue = env.FEDERATION_QUEUE ? new WorkersMessageQueue(env.FEDERATION_QUEUE) : undefined;
  const federation = await builder.build({
    kv: env.KV ? new WorkersKvStore(env.KV) : new MemoryKvStore(),
    // Cloudflare Queues are consumed by the Worker's queue() handler, never polled.
    ...(queue && { queue, manuallyStartQueue: true }),
    ...(plugin.origin && { origin: plugin.origin }),
    allowPrivateAddress,
    userAgent: { software: `maiblog/${MAIBLOG_VERSION}` },
  });
  return new ApRuntime(plugin, federation, {
    allowPrivateAddress,
    ...(queue && { queue }),
    ...(env.FEDERATION_EGRESS && { egress: env.FEDERATION_EGRESS }),
  });
}

/** One runtime (and one Fedify federation) per environment. */
export function getApRuntime(plugin: PluginContext<ApSettings>): Promise<ApRuntime> {
  let runtime = runtimes.get(plugin);
  if (!runtime) {
    runtime = build(plugin);
    runtimes.set(plugin, runtime);
    runtime.catch(() => runtimes.delete(plugin));
  }
  return runtime;
}

/** Tests: use a prepared runtime (e.g. on @fedify/testing's mock federation). */
export function setApRuntime(plugin: PluginContext<ApSettings>, runtime: ApRuntime): void {
  runtimes.set(plugin, Promise.resolve(runtime));
}

export type { ActorRecord };
