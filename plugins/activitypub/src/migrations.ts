import type { PluginMigration } from '@m-ai-blog/plugin-sdk';

// Tables owned by the plugin. follows / remote_actors / inbox_items are core tables.
export const migrations: PluginMigration[] = [
  {
    id: '0001_init',
    statements: [
      `CREATE TABLE ap_keys (
        actor_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        public_jwk TEXT NOT NULL,
        private_jwk TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (actor_id, kind)
      )`,
      `CREATE TABLE ap_followers (
        id TEXT PRIMARY KEY NOT NULL,
        actor_id TEXT NOT NULL,
        remote_actor_id TEXT NOT NULL,
        follow_uri TEXT,
        status TEXT NOT NULL DEFAULT 'accepted',
        created_at INTEGER NOT NULL
      )`,
      'CREATE UNIQUE INDEX ap_followers_pair_unique ON ap_followers (actor_id, remote_actor_id)',
      `CREATE TABLE ap_blog_settings (
        actor_id TEXT PRIMARY KEY NOT NULL,
        manually_approves INTEGER NOT NULL DEFAULT 0,
        blocked_json TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE ap_pending_updates (
        post_id TEXT PRIMARY KEY NOT NULL,
        revision_id TEXT NOT NULL,
        due_at INTEGER NOT NULL
      )`,
      `CREATE TABLE ap_reactions (
        post_id TEXT NOT NULL,
        actor_uri TEXT NOT NULL,
        kind TEXT NOT NULL,
        activity_uri TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (post_id, actor_uri, kind)
      )`,
    ],
  },
];
