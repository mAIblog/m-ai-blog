import type { FederationPort } from '@m-ai-blog/core';
import { definePlugin, type PluginContext } from '@m-ai-blog/plugin-sdk';
import { createRemoteTools } from './mcp.ts';
import { migrations } from './migrations.ts';
import { ApStore } from './store.ts';
import { PLUGIN_NAME, PLUGIN_VERSION, settingsSchema, type ApSettings } from './settings.ts';

// Fedify is loaded on first use: the plugin definition itself stays light, and the server
// entry (also evaluated by Node during static generation) does not pull it in eagerly.
const runtimeOf = async (ctx: PluginContext<ApSettings>) =>
  (await import('./runtime.ts')).getApRuntime(ctx);

const AP_ACCEPT = /application\/(activity\+json|ld\+json)/i;

/**
 * ActivityPub federation (design §7): blogs are actors (users: Person, orgs: Group),
 * published posts are delivered as Article objects, and local users can follow remote actors.
 */
export const activityPub = definePlugin({
  name: PLUGIN_NAME,
  version: PLUGIN_VERSION,
  title: 'ActivityPub',
  description:
    'ブログを ActivityPub の Actor として公開し、記事を Article として配信します。Mastodon などからフォローでき、リモートのブログをフォローできます。',
  defaultEnabled: true,
  settingsSchema,
  migrations,
  adminPanels: [
    {
      id: 'delivery',
      title: '配信',
      description: '公開済みの記事を更新したときの配り方。',
      fields: ['updateDebounceSeconds'],
    },
    {
      id: 'moderation',
      title: 'モデレーション',
      description: 'インスタンス全体でブロックするホスト。',
      fields: ['blockedHosts'],
    },
    {
      id: 'delegation',
      title: '編集の委任',
      description: 'ほかのサーバーの Org に記事の編集を委任したときの確認。',
      fields: ['memberCacheSeconds'],
    },
  ],
  mcpTools: (ctx) => createRemoteTools(ctx),
  hooks: {
    // Delivery waits for the core's grace period (design §4): the Create goes out when the
    // delivery is due, with the published revision of that moment, never at the site publish.
    'post:federate': async ({ post }, ctx) => (await runtimeOf(ctx)).publish(post),
    // Edits made before delivery are part of that first Create, not separate Updates.
    'post:afterUpdate': async ({ post, revision }, ctx) => {
      if (post.federationState === 'delivered') {
        await (await runtimeOf(ctx)).scheduleUpdate(post, revision.id);
      }
    },
    // Nothing to retract from other servers when the post never reached them.
    'post:afterDelete': async ({ post, delivered }, ctx) => {
      if (delivered) await (await runtimeOf(ctx)).remove(post);
    },
    // Account deletion (design §3.1): the delivered posts and the actor are retracted.
    'blog:afterDelete': async ({ actor, federatedPostIds }, ctx) =>
      (await runtimeOf(ctx)).retractActor(actor.id, federatedPostIds),
  },
  jobs: {
    'flush-update': async (payload, ctx) => {
      const postId = (payload as { postId?: unknown } | null)?.postId;
      if (typeof postId === 'string') await (await runtimeOf(ctx)).flushUpdate(postId);
    },
    'retract-actor': async (payload, ctx) => {
      const actorId = (payload as { actorId?: unknown } | null)?.actorId;
      if (typeof actorId === 'string') await (await runtimeOf(ctx)).continueRetraction(actorId);
    },
  },
  queue: {
    // The Fedify delivery / inbox queue (wrangler binding FEDERATION_QUEUE).
    handles: (queueName) => queueName.includes('federation'),
    process: async (batch, ctx) => (await runtimeOf(ctx)).processQueue(batch.messages),
  },
  routes: {
    paths: [
      '/users',
      '/inbox',
      '/ap',
      // Delegated edit API for members of remote orgs (HTTP Signatures, design §7.2).
      '/api/federated',
      '/nodeinfo',
      '/.well-known/webfinger',
      '/.well-known/nodeinfo',
    ],
    match: (request) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') return false;
      const accept = request.headers.get('accept') ?? '';
      return (
        AP_ACCEPT.test(accept) &&
        !/text\/html/i.test(accept) &&
        new URL(request.url).pathname.startsWith('/@')
      );
    },
    app: async (ctx) => (await import('./routes.ts')).createRoutes(ctx),
  },
  ports: (ctx) => {
    const port = async () => (await runtimeOf(ctx)).port();
    const federation: FederationPort = {
      resolveActor: async (query) => (await port()).resolveActor(query),
      sendFollow: async (input) => (await port()).sendFollow(input),
      sendUnfollow: async (input) => (await port()).sendUnfollow(input),
      listFollowers: async (actorId, options) => (await port()).listFollowers(actorId, options),
      // Shown on every blog page: answered from the store without loading Fedify.
      countFollowers: (actorId) => new ApStore(ctx.db).countFollowers(actorId),
      listSyndicatedArticles: async (orgActorId, options) =>
        (await port()).listSyndicatedArticles(orgActorId, options),
      getSyndicatedArticle: async (orgActorId, id) =>
        (await port()).getSyndicatedArticle(orgActorId, id),
      countReactions: async (postId) => {
        const store = new ApStore(ctx.db);
        const [counts, emojis] = await Promise.all([
          store.countReactions(postId),
          store.countEmojiReactions(postId),
        ]);
        return { likes: counts.like, announces: counts.announce, emojis };
      },
      removeBlockedFollowers: async (input) => (await port()).removeBlockedFollowers(input),
    };
    return { federation };
  },
});

export default activityPub;
export { settingsSchema, type ApSettings } from './settings.ts';
