import type { PluginDatabase } from '@m-ai-blog/plugin-sdk';

export type KeyKind = 'rsa' | 'ed25519';

export interface StoredKeyPair {
  kind: KeyKind;
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
}

export interface FollowerRow {
  id: string;
  actorId: string;
  remoteActorId: string;
  followUri: string | null;
  status: 'pending' | 'accepted';
  createdAt: number;
}

export interface FollowerWithActor extends FollowerRow {
  uri: string;
  handle: string | null;
  host: string;
  type: string | null;
  displayName: string | null;
  inboxUrl: string | null;
  sharedInboxUrl: string | null;
  softwareName: string | null;
  fetchedAt: number | null;
}

export interface BlogFederationSettings {
  /** Follow requests wait for the owner's approval. */
  manuallyApprovesFollowers: boolean;
  /** Blocked hosts or actor URIs. */
  blocked: string[];
}

export type ReactionKind = 'like' | 'announce';

interface RawFollower {
  id: string;
  actor_id: string;
  remote_actor_id: string;
  follow_uri: string | null;
  status: 'pending' | 'accepted';
  created_at: number;
}

const toFollower = (row: RawFollower): FollowerRow => ({
  id: row.id,
  actorId: row.actor_id,
  remoteActorId: row.remote_actor_id,
  followUri: row.follow_uri,
  status: row.status,
  createdAt: row.created_at,
});

const FOLLOWER_JOIN = `SELECT f.id, f.actor_id, f.remote_actor_id, f.follow_uri, f.status, f.created_at,
    r.uri, r.handle, r.host, r.type, r.display_name, r.inbox_url, r.shared_inbox_url,
    r.software_name, r.fetched_at
  FROM ap_followers f JOIN remote_actors r ON r.id = f.remote_actor_id`;

type RawFollowerWithActor = RawFollower & {
  uri: string;
  handle: string | null;
  host: string;
  type: string | null;
  display_name: string | null;
  inbox_url: string | null;
  shared_inbox_url: string | null;
  software_name: string | null;
  fetched_at: number | null;
};

const toFollowerWithActor = (row: RawFollowerWithActor): FollowerWithActor => ({
  ...toFollower(row),
  uri: row.uri,
  handle: row.handle,
  host: row.host,
  type: row.type,
  displayName: row.display_name,
  inboxUrl: row.inbox_url,
  sharedInboxUrl: row.shared_inbox_url,
  softwareName: row.software_name,
  fetchedAt: row.fetched_at,
});

/** The plugin's own tables. */
export class ApStore {
  readonly #db: PluginDatabase;

  constructor(db: PluginDatabase) {
    this.#db = db;
  }

  async getKeys(actorId: string): Promise<StoredKeyPair[]> {
    const rows = await this.#db.all<{ kind: KeyKind; public_jwk: string; private_jwk: string }>(
      'SELECT kind, public_jwk, private_jwk FROM ap_keys WHERE actor_id = ? ORDER BY kind DESC',
      [actorId],
    );
    return rows.map((row) => ({
      kind: row.kind,
      publicJwk: JSON.parse(row.public_jwk) as JsonWebKey,
      privateJwk: JSON.parse(row.private_jwk) as JsonWebKey,
    }));
  }

  /** Keeps the first pair stored for (actor, kind); concurrent generators converge on it. */
  async insertKey(actorId: string, pair: StoredKeyPair): Promise<void> {
    await this.#db.run(
      `INSERT OR IGNORE INTO ap_keys (actor_id, kind, public_jwk, private_jwk, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [
        actorId,
        pair.kind,
        JSON.stringify(pair.publicJwk),
        JSON.stringify(pair.privateJwk),
        Date.now(),
      ],
    );
  }

  async getBlogSettings(actorId: string): Promise<BlogFederationSettings> {
    const row = await this.#db.first<{ manually_approves: number; blocked_json: string }>(
      'SELECT manually_approves, blocked_json FROM ap_blog_settings WHERE actor_id = ?',
      [actorId],
    );
    if (!row) return { manuallyApprovesFollowers: false, blocked: [] };
    let blocked: string[] = [];
    try {
      const parsed: unknown = JSON.parse(row.blocked_json);
      if (Array.isArray(parsed)) blocked = parsed.filter((v): v is string => typeof v === 'string');
    } catch {
      blocked = [];
    }
    return { manuallyApprovesFollowers: row.manually_approves === 1, blocked };
  }

  async setBlogSettings(actorId: string, settings: BlogFederationSettings): Promise<void> {
    await this.#db.run(
      `INSERT INTO ap_blog_settings (actor_id, manually_approves, blocked_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (actor_id) DO UPDATE SET manually_approves = excluded.manually_approves,
         blocked_json = excluded.blocked_json, updated_at = excluded.updated_at`,
      [
        actorId,
        settings.manuallyApprovesFollowers ? 1 : 0,
        JSON.stringify(settings.blocked),
        Date.now(),
      ],
    );
  }

  /** Insert or refresh a follower; `created` tells whether it is new. */
  async upsertFollower(input: {
    actorId: string;
    remoteActorId: string;
    followUri: string | null;
    status: 'pending' | 'accepted';
  }): Promise<{ follower: FollowerRow; created: boolean }> {
    const existing = await this.findFollower(input.actorId, input.remoteActorId);
    if (existing) {
      // An already accepted follower stays accepted when the Follow is repeated.
      const status = existing.status === 'accepted' ? 'accepted' : input.status;
      await this.#db.run('UPDATE ap_followers SET follow_uri = ?, status = ? WHERE id = ?', [
        input.followUri,
        status,
        existing.id,
      ]);
      return { follower: { ...existing, followUri: input.followUri, status }, created: false };
    }
    const id = crypto.randomUUID();
    await this.#db.run(
      `INSERT OR IGNORE INTO ap_followers (id, actor_id, remote_actor_id, follow_uri, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, input.actorId, input.remoteActorId, input.followUri, input.status, Date.now()],
    );
    const follower = await this.findFollower(input.actorId, input.remoteActorId);
    if (!follower) throw new Error('follower insert failed');
    return { follower, created: follower.id === id };
  }

  async findFollower(actorId: string, remoteActorId: string): Promise<FollowerRow | null> {
    const row = await this.#db.first<RawFollower>(
      'SELECT * FROM ap_followers WHERE actor_id = ? AND remote_actor_id = ?',
      [actorId, remoteActorId],
    );
    return row ? toFollower(row) : null;
  }

  async getFollower(id: string): Promise<FollowerWithActor | null> {
    const row = await this.#db.first<RawFollowerWithActor>(`${FOLLOWER_JOIN} WHERE f.id = ?`, [id]);
    return row ? toFollowerWithActor(row) : null;
  }

  async setFollowerStatus(id: string, status: 'pending' | 'accepted'): Promise<void> {
    await this.#db.run('UPDATE ap_followers SET status = ? WHERE id = ?', [status, id]);
  }

  async deleteFollower(id: string): Promise<void> {
    await this.#db.run('DELETE FROM ap_followers WHERE id = ?', [id]);
  }

  /**
   * Removes a follower. With `followUri` (the Follow being undone) only that very follow
   * is removed: an Undo that arrives after a newer Follow must not cancel the new one.
   */
  async deleteFollowerByPair(
    actorId: string,
    remoteActorId: string,
    followUri?: string | null,
  ): Promise<number> {
    const result = followUri
      ? await this.#db.run(
          `DELETE FROM ap_followers WHERE actor_id = ? AND remote_actor_id = ?
             AND (follow_uri = ? OR follow_uri IS NULL)`,
          [actorId, remoteActorId, followUri],
        )
      : await this.#db.run('DELETE FROM ap_followers WHERE actor_id = ? AND remote_actor_id = ?', [
          actorId,
          remoteActorId,
        ]);
    return result.changes;
  }

  async deleteFollowersOfRemoteActor(remoteActorId: string): Promise<void> {
    await this.#db.run('DELETE FROM ap_followers WHERE remote_actor_id = ?', [remoteActorId]);
  }

  async listFollowers(
    actorId: string,
    options: { status?: 'pending' | 'accepted'; limit?: number } = {},
  ): Promise<FollowerWithActor[]> {
    const params: unknown[] = [actorId];
    let where = 'WHERE f.actor_id = ?';
    if (options.status) {
      where += ' AND f.status = ?';
      params.push(options.status);
    }
    params.push(options.limit ?? 10000);
    const rows = await this.#db.all<RawFollowerWithActor>(
      `${FOLLOWER_JOIN} ${where} ORDER BY f.created_at DESC LIMIT ?`,
      params,
    );
    return rows.map(toFollowerWithActor);
  }

  async countFollowers(actorId: string): Promise<number> {
    const row = await this.#db.first<{ n: number }>(
      "SELECT count(*) AS n FROM ap_followers WHERE actor_id = ? AND status = 'accepted'",
      [actorId],
    );
    return row?.n ?? 0;
  }

  async setPendingUpdate(postId: string, revisionId: string, dueAt: number): Promise<void> {
    await this.#db.run(
      `INSERT INTO ap_pending_updates (post_id, revision_id, due_at) VALUES (?, ?, ?)
       ON CONFLICT (post_id) DO UPDATE SET revision_id = excluded.revision_id,
         due_at = excluded.due_at`,
      [postId, revisionId, dueAt],
    );
  }

  async getPendingUpdate(postId: string): Promise<{ revisionId: string; dueAt: number } | null> {
    const row = await this.#db.first<{ revision_id: string; due_at: number }>(
      'SELECT revision_id, due_at FROM ap_pending_updates WHERE post_id = ?',
      [postId],
    );
    return row ? { revisionId: row.revision_id, dueAt: row.due_at } : null;
  }

  /** True when this call removed the row (so only one flush delivers the update). */
  async takePendingUpdate(postId: string, dueAt: number): Promise<boolean> {
    const result = await this.#db.run(
      'DELETE FROM ap_pending_updates WHERE post_id = ? AND due_at = ?',
      [postId, dueAt],
    );
    return result.changes > 0;
  }

  async clearPendingUpdate(postId: string): Promise<void> {
    await this.#db.run('DELETE FROM ap_pending_updates WHERE post_id = ?', [postId]);
  }

  async addReaction(input: {
    postId: string;
    actorUri: string;
    kind: ReactionKind;
    activityUri: string | null;
  }): Promise<void> {
    await this.#db.run(
      `INSERT OR IGNORE INTO ap_reactions (post_id, actor_uri, kind, activity_uri, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [input.postId, input.actorUri, input.kind, input.activityUri, Date.now()],
    );
  }

  async removeReaction(postId: string, actorUri: string, kind: ReactionKind): Promise<void> {
    await this.#db.run(
      'DELETE FROM ap_reactions WHERE post_id = ? AND actor_uri = ? AND kind = ?',
      [postId, actorUri, kind],
    );
  }

  async removeReactionByActivity(activityUri: string, actorUri: string): Promise<number> {
    const result = await this.#db.run(
      'DELETE FROM ap_reactions WHERE activity_uri = ? AND actor_uri = ?',
      [activityUri, actorUri],
    );
    return result.changes;
  }

  async countReactions(postId: string): Promise<Record<ReactionKind, number>> {
    const rows = await this.#db.all<{ kind: ReactionKind; n: number }>(
      'SELECT kind, count(*) AS n FROM ap_reactions WHERE post_id = ? GROUP BY kind',
      [postId],
    );
    const counts: Record<ReactionKind, number> = { like: 0, announce: 0 };
    for (const row of rows) counts[row.kind] = row.n;
    return counts;
  }

  async instanceUsage(): Promise<{ users: number; posts: number }> {
    const [users, posts] = await Promise.all([
      this.#db.first<{ n: number }>('SELECT count(*) AS n FROM actors'),
      this.#db.first<{ n: number }>(
        'SELECT count(*) AS n FROM posts WHERE published_revision_id IS NOT NULL AND deleted_at IS NULL',
      ),
    ]);
    return { users: users?.n ?? 0, posts: posts?.n ?? 0 };
  }
}
