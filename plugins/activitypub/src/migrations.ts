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
  {
    // Cross-server org publishing and delegated editing (design §7.1 - §7.3).
    id: '0002_syndication',
    statements: [
      // Author side: a local post offered to / listed by a remote org.
      `CREATE TABLE ap_placements (
        id TEXT PRIMARY KEY NOT NULL,
        post_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        remote_actor_id TEXT NOT NULL,
        org_uri TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        offered_by_user_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      'CREATE UNIQUE INDEX ap_placements_post_org_unique ON ap_placements (post_id, org_uri)',
      // Org side: an article a remote author offered to a local org, and its copy.
      `CREATE TABLE ap_submissions (
        id TEXT PRIMARY KEY NOT NULL,
        org_actor_id TEXT NOT NULL,
        remote_actor_id TEXT NOT NULL,
        offer_uri TEXT NOT NULL,
        object_uri TEXT NOT NULL,
        author_uri TEXT NOT NULL,
        url TEXT,
        title TEXT,
        summary TEXT,
        content_html TEXT,
        published_at INTEGER,
        object_updated_at INTEGER,
        status TEXT NOT NULL DEFAULT 'pending',
        decided_by_user_id TEXT,
        decided_at INTEGER,
        created_at INTEGER NOT NULL
      )`,
      'CREATE UNIQUE INDEX ap_submissions_org_object_unique ON ap_submissions (org_actor_id, object_uri)',
      'CREATE INDEX ap_submissions_object_idx ON ap_submissions (object_uri)',
      // Org side: edit grants received from remote authors (the author's server is the authority).
      `CREATE TABLE ap_remote_grants (
        id TEXT PRIMARY KEY NOT NULL,
        grant_uri TEXT NOT NULL UNIQUE,
        offer_uri TEXT NOT NULL,
        org_actor_id TEXT NOT NULL,
        grantor_uri TEXT NOT NULL,
        api_url TEXT NOT NULL,
        post_url TEXT,
        title TEXT,
        operations_json TEXT NOT NULL,
        allowed_members_json TEXT,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        created_at INTEGER NOT NULL
      )`,
      'CREATE INDEX ap_remote_grants_org_idx ON ap_remote_grants (org_actor_id)',
      // Author side: members of grantee orgs, cached for a short time (design §7.3).
      `CREATE TABLE ap_member_cache (
        org_uri TEXT PRIMARY KEY NOT NULL,
        members_json TEXT NOT NULL,
        fetched_at INTEGER NOT NULL
      )`,
    ],
  },
  {
    // Account deletion (design §3.1): deleted local actors answer 410 Gone with a Tombstone,
    // and the posts they had delivered are retracted (Delete) in batches through the queue.
    id: '0003_account_deletion',
    statements: [
      `CREATE TABLE ap_deleted_actors (
        actor_id TEXT PRIMARY KEY NOT NULL,
        deleted_at INTEGER NOT NULL
      )`,
      `CREATE TABLE ap_retractions (
        actor_id TEXT NOT NULL,
        post_id TEXT NOT NULL,
        PRIMARY KEY (actor_id, post_id)
      )`,
    ],
  },
  {
    // Emoji reactions (design §7.7): Like and EmojiReact carry the emoji they count as (a plain
    // Like is ❤️, anything outside the fixed set is 'other'); boosts keep ''. One row per actor,
    // post and emoji. Likes stored before this count as ❤️.
    id: '0004_emoji_reactions',
    statements: [
      `CREATE TABLE ap_reactions_v2 (
        post_id TEXT NOT NULL,
        actor_uri TEXT NOT NULL,
        kind TEXT NOT NULL,
        emoji TEXT NOT NULL DEFAULT '',
        activity_uri TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (post_id, actor_uri, kind, emoji)
      )`,
      `INSERT OR IGNORE INTO ap_reactions_v2 (post_id, actor_uri, kind, emoji, activity_uri, created_at)
        SELECT post_id, actor_uri, kind, CASE kind WHEN 'like' THEN '❤️' ELSE '' END, activity_uri, created_at
        FROM ap_reactions`,
      'DROP TABLE ap_reactions',
      'ALTER TABLE ap_reactions_v2 RENAME TO ap_reactions',
      'CREATE INDEX ap_reactions_activity_idx ON ap_reactions (activity_uri)',
    ],
  },
];
