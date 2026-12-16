import { LIKE_REACTION } from '@m-ai-blog/core';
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
  url: string | null;
}

export interface BlogFederationSettings {
  /** Follow requests wait for the owner's approval. */
  manuallyApprovesFollowers: boolean;
  /** Blocked hosts or actor URIs. */
  blocked: string[];
}

export type ReactionKind = 'like' | 'announce';

export type PlacementStatus = 'pending' | 'accepted' | 'rejected' | 'withdrawn';

/** A local post offered to a remote org. */
export interface PlacementRow {
  id: string;
  postId: string;
  /** Local actor that sent the Offer (the post's owner). */
  actorId: string;
  remoteActorId: string;
  orgUri: string;
  status: PlacementStatus;
  createdAt: number;
  updatedAt: number;
  org: RemoteActorColumns;
}

export interface RemoteActorColumns {
  uri: string;
  handle: string | null;
  host: string;
  displayName: string | null;
  url: string | null;
  inboxUrl: string | null;
  sharedInboxUrl: string | null;
  softwareName: string | null;
}

export type SubmissionStatus = 'pending' | 'accepted' | 'rejected' | 'withdrawn';

export interface SubmissionContent {
  url: string;
  title: string | null;
  summary: string | null;
  contentHtml: string | null;
  publishedAt: Date | null;
  updatedAt: Date | null;
}

/** A remote article offered to a local org, with the stored copy. */
export interface SubmissionRow {
  id: string;
  orgActorId: string;
  remoteActorId: string;
  offerUri: string;
  objectUri: string;
  authorUri: string;
  url: string | null;
  title: string | null;
  summary: string | null;
  contentHtml: string | null;
  publishedAt: number | null;
  objectUpdatedAt: number | null;
  status: SubmissionStatus;
  decidedAt: number | null;
  createdAt: number;
  author: RemoteActorColumns;
}

/** An edit grant a remote author gave to a local org. */
export interface RemoteGrantRow {
  id: string;
  grantUri: string;
  offerUri: string;
  orgActorId: string;
  grantorUri: string;
  /** Delegated edit API of the post on the author's server. */
  apiUrl: string;
  postUrl: string | null;
  title: string | null;
  operations: string[];
  allowedMembers: string[] | null;
  expiresAt: number;
  revokedAt: number | null;
  createdAt: number;
}

function parseStringList(json: string | null): string[] | null {
  if (!json) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : null;
  } catch {
    return null;
  }
}

const REMOTE_COLUMNS = `r.uri, r.handle, r.host, r.display_name, r.url AS profile_url, r.inbox_url,
    r.shared_inbox_url, r.software_name`;

interface RawRemoteColumns {
  uri: string;
  handle: string | null;
  host: string;
  display_name: string | null;
  profile_url: string | null;
  inbox_url: string | null;
  shared_inbox_url: string | null;
  software_name: string | null;
}

const toRemoteColumns = (row: RawRemoteColumns): RemoteActorColumns => ({
  uri: row.uri,
  handle: row.handle,
  host: row.host,
  displayName: row.display_name,
  url: row.profile_url,
  inboxUrl: row.inbox_url,
  sharedInboxUrl: row.shared_inbox_url,
  softwareName: row.software_name,
});

const PLACEMENT_JOIN = `SELECT p.id, p.post_id, p.actor_id, p.remote_actor_id, p.org_uri, p.status,
    p.created_at, p.updated_at, ${REMOTE_COLUMNS}
  FROM ap_placements p JOIN remote_actors r ON r.id = p.remote_actor_id`;

type RawPlacement = RawRemoteColumns & {
  id: string;
  post_id: string;
  actor_id: string;
  remote_actor_id: string;
  org_uri: string;
  status: PlacementStatus;
  created_at: number;
  updated_at: number;
};

const toPlacement = (row: RawPlacement): PlacementRow => ({
  id: row.id,
  postId: row.post_id,
  actorId: row.actor_id,
  remoteActorId: row.remote_actor_id,
  orgUri: row.org_uri,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  org: toRemoteColumns(row),
});

const SUBMISSION_JOIN = `SELECT s.id, s.org_actor_id, s.remote_actor_id, s.offer_uri, s.object_uri,
    s.author_uri, s.url AS object_url, s.title, s.summary, s.content_html, s.published_at,
    s.object_updated_at, s.status, s.decided_at, s.created_at, ${REMOTE_COLUMNS}
  FROM ap_submissions s JOIN remote_actors r ON r.id = s.remote_actor_id`;

type RawSubmission = RawRemoteColumns & {
  id: string;
  org_actor_id: string;
  remote_actor_id: string;
  offer_uri: string;
  object_uri: string;
  author_uri: string;
  object_url: string | null;
  title: string | null;
  summary: string | null;
  content_html: string | null;
  published_at: number | null;
  object_updated_at: number | null;
  status: SubmissionStatus;
  decided_at: number | null;
  created_at: number;
};

const toSubmission = (row: RawSubmission): SubmissionRow => ({
  id: row.id,
  orgActorId: row.org_actor_id,
  remoteActorId: row.remote_actor_id,
  offerUri: row.offer_uri,
  objectUri: row.object_uri,
  authorUri: row.author_uri,
  url: row.object_url,
  title: row.title,
  summary: row.summary,
  contentHtml: row.content_html,
  publishedAt: row.published_at,
  objectUpdatedAt: row.object_updated_at,
  status: row.status,
  decidedAt: row.decided_at,
  createdAt: row.created_at,
  author: toRemoteColumns(row),
});

interface RawRemoteGrant {
  id: string;
  grant_uri: string;
  offer_uri: string;
  org_actor_id: string;
  grantor_uri: string;
  api_url: string;
  post_url: string | null;
  title: string | null;
  operations_json: string;
  allowed_members_json: string | null;
  expires_at: number;
  revoked_at: number | null;
  created_at: number;
}

const toRemoteGrant = (row: RawRemoteGrant): RemoteGrantRow => ({
  id: row.id,
  grantUri: row.grant_uri,
  offerUri: row.offer_uri,
  orgActorId: row.org_actor_id,
  grantorUri: row.grantor_uri,
  apiUrl: row.api_url,
  postUrl: row.post_url,
  title: row.title,
  operations: parseStringList(row.operations_json) ?? [],
  allowedMembers: parseStringList(row.allowed_members_json),
  expiresAt: row.expires_at,
  revokedAt: row.revoked_at,
  createdAt: row.created_at,
});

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
    r.software_name, r.fetched_at, r.url AS profile_url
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
  profile_url: string | null;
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
  url: row.profile_url,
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

  /**
   * Followers of every local actor whose server's host contains `fragment` (candidates for a
   * server block; the caller applies the exact rule).
   */
  async listFollowersOnHost(fragment: string): Promise<FollowerWithActor[]> {
    if (!fragment) return [];
    const like = `%${fragment.toLowerCase().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const rows = await this.#db.all<RawFollowerWithActor>(
      `${FOLLOWER_JOIN} WHERE lower(r.host) LIKE ? ESCAPE '\\' ORDER BY f.created_at DESC LIMIT 10000`,
      [like],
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

  /** `emoji`: the ReactionKey of a like (Like / EmojiReact); boosts have none. */
  async addReaction(input: {
    postId: string;
    actorUri: string;
    kind: ReactionKind;
    emoji?: string;
    activityUri: string | null;
  }): Promise<void> {
    await this.#db.run(
      `INSERT OR IGNORE INTO ap_reactions (post_id, actor_uri, kind, emoji, activity_uri, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        input.postId,
        input.actorUri,
        input.kind,
        input.kind === 'like' ? (input.emoji ?? LIKE_REACTION) : '',
        input.activityUri,
        Date.now(),
      ],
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

  /** Likes and emoji reactions of a post per ReactionKey (fixed emoji or 'other'). */
  async countEmojiReactions(postId: string): Promise<Record<string, number>> {
    const rows = await this.#db.all<{ emoji: string; n: number }>(
      `SELECT emoji, count(*) AS n FROM ap_reactions
       WHERE post_id = ? AND kind = 'like' GROUP BY emoji`,
      [postId],
    );
    return Object.fromEntries(rows.map((r) => [r.emoji, r.n]));
  }

  // ---- placements (author side) ----

  async upsertPlacement(input: {
    postId: string;
    actorId: string;
    remoteActorId: string;
    orgUri: string;
    offeredByUserId: string | null;
  }): Promise<PlacementRow> {
    const now = Date.now();
    await this.#db.run(
      `INSERT INTO ap_placements
         (id, post_id, actor_id, remote_actor_id, org_uri, status, offered_by_user_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)
       ON CONFLICT (post_id, org_uri) DO UPDATE SET id = excluded.id, status = 'pending',
         actor_id = excluded.actor_id, remote_actor_id = excluded.remote_actor_id,
         offered_by_user_id = excluded.offered_by_user_id, updated_at = excluded.updated_at`,
      [
        crypto.randomUUID(),
        input.postId,
        input.actorId,
        input.remoteActorId,
        input.orgUri,
        input.offeredByUserId,
        now,
        now,
      ],
    );
    const row = await this.#db.first<RawPlacement>(
      `${PLACEMENT_JOIN} WHERE p.post_id = ? AND p.org_uri = ?`,
      [input.postId, input.orgUri],
    );
    if (!row) throw new Error('placement insert failed');
    return toPlacement(row);
  }

  async getPlacement(id: string): Promise<PlacementRow | null> {
    const row = await this.#db.first<RawPlacement>(`${PLACEMENT_JOIN} WHERE p.id = ?`, [id]);
    return row ? toPlacement(row) : null;
  }

  async listPlacements(postId: string, status?: PlacementStatus): Promise<PlacementRow[]> {
    const rows = status
      ? await this.#db.all<RawPlacement>(
          `${PLACEMENT_JOIN} WHERE p.post_id = ? AND p.status = ? ORDER BY p.created_at DESC`,
          [postId, status],
        )
      : await this.#db.all<RawPlacement>(
          `${PLACEMENT_JOIN} WHERE p.post_id = ? ORDER BY p.created_at DESC`,
          [postId],
        );
    return rows.map(toPlacement);
  }

  /** Moves a placement between states; false when it was not in one of `from`. */
  async setPlacementStatus(
    id: string,
    status: PlacementStatus,
    from: PlacementStatus[],
  ): Promise<boolean> {
    const result = await this.#db.run(
      `UPDATE ap_placements SET status = ?, updated_at = ?
       WHERE id = ? AND status IN (${from.map(() => '?').join(', ')})`,
      [status, Date.now(), id, ...from],
    );
    return result.changes > 0;
  }

  async findPlacement(postId: string, orgUri: string): Promise<PlacementRow | null> {
    const row = await this.#db.first<RawPlacement>(
      `${PLACEMENT_JOIN} WHERE p.post_id = ? AND p.org_uri = ?`,
      [postId, orgUri],
    );
    return row ? toPlacement(row) : null;
  }

  async deletePlacements(postId: string): Promise<void> {
    await this.#db.run('DELETE FROM ap_placements WHERE post_id = ?', [postId]);
  }

  // ---- submissions (org side) ----

  /**
   * Stores an offered article. A new offer of a rejected / withdrawn article waits for a
   * decision again; a listed one stays listed and only gets the fresh content.
   */
  async upsertSubmission(input: {
    orgActorId: string;
    remoteActorId: string;
    offerUri: string;
    objectUri: string;
    authorUri: string;
    content: SubmissionContent;
  }): Promise<{ submission: SubmissionRow; pending: boolean }> {
    const existing = await this.findSubmission(input.orgActorId, input.objectUri);
    const { content } = input;
    if (existing) {
      const status = existing.status === 'accepted' ? 'accepted' : 'pending';
      await this.#db.run(
        `UPDATE ap_submissions SET remote_actor_id = ?, offer_uri = ?, author_uri = ?, url = ?,
           title = ?, summary = ?, content_html = ?, published_at = ?, object_updated_at = ?,
           status = ?, decided_by_user_id = CASE WHEN ? = 'pending' THEN NULL ELSE decided_by_user_id END,
           decided_at = CASE WHEN ? = 'pending' THEN NULL ELSE decided_at END
         WHERE id = ?`,
        [
          input.remoteActorId,
          input.offerUri,
          input.authorUri,
          content.url,
          content.title,
          content.summary,
          content.contentHtml,
          content.publishedAt?.getTime() ?? null,
          content.updatedAt?.getTime() ?? null,
          status,
          status,
          status,
          existing.id,
        ],
      );
    } else {
      await this.#db.run(
        `INSERT OR IGNORE INTO ap_submissions
           (id, org_actor_id, remote_actor_id, offer_uri, object_uri, author_uri, url, title,
            summary, content_html, published_at, object_updated_at, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        [
          crypto.randomUUID(),
          input.orgActorId,
          input.remoteActorId,
          input.offerUri,
          input.objectUri,
          input.authorUri,
          content.url,
          content.title,
          content.summary,
          content.contentHtml,
          content.publishedAt?.getTime() ?? null,
          content.updatedAt?.getTime() ?? null,
          Date.now(),
        ],
      );
    }
    const submission = await this.findSubmission(input.orgActorId, input.objectUri);
    if (!submission) throw new Error('submission insert failed');
    return {
      submission,
      pending: submission.status === 'pending' && existing?.status !== 'pending',
    };
  }

  async findSubmission(orgActorId: string, objectUri: string): Promise<SubmissionRow | null> {
    const row = await this.#db.first<RawSubmission>(
      `${SUBMISSION_JOIN} WHERE s.org_actor_id = ? AND s.object_uri = ?`,
      [orgActorId, objectUri],
    );
    return row ? toSubmission(row) : null;
  }

  async getSubmission(id: string): Promise<SubmissionRow | null> {
    const row = await this.#db.first<RawSubmission>(`${SUBMISSION_JOIN} WHERE s.id = ?`, [id]);
    return row ? toSubmission(row) : null;
  }

  async listSubmissions(
    orgActorId: string,
    options: { status?: SubmissionStatus; limit?: number } = {},
  ): Promise<SubmissionRow[]> {
    const params: unknown[] = [orgActorId];
    let where = 'WHERE s.org_actor_id = ?';
    if (options.status) {
      where += ' AND s.status = ?';
      params.push(options.status);
    }
    params.push(options.limit ?? 200);
    const rows = await this.#db.all<RawSubmission>(
      `${SUBMISSION_JOIN} ${where}
       ORDER BY coalesce(s.published_at, s.created_at) DESC, s.created_at DESC LIMIT ?`,
      params,
    );
    return rows.map(toSubmission);
  }

  /** Every org's copy of an object, whatever its state. */
  async listSubmissionsOfObject(objectUri: string, authorUri: string): Promise<SubmissionRow[]> {
    const rows = await this.#db.all<RawSubmission>(
      `${SUBMISSION_JOIN} WHERE s.object_uri = ? AND s.author_uri = ?`,
      [objectUri, authorUri],
    );
    return rows.map(toSubmission);
  }

  async findSubmissionByOffer(offerUri: string, authorUri: string): Promise<SubmissionRow | null> {
    const row = await this.#db.first<RawSubmission>(
      `${SUBMISSION_JOIN} WHERE s.offer_uri = ? AND s.author_uri = ?`,
      [offerUri, authorUri],
    );
    return row ? toSubmission(row) : null;
  }

  async updateSubmissionContent(id: string, content: SubmissionContent): Promise<void> {
    await this.#db.run(
      `UPDATE ap_submissions SET url = ?, title = ?, summary = ?, content_html = ?,
         published_at = ?, object_updated_at = ? WHERE id = ?`,
      [
        content.url,
        content.title,
        content.summary,
        content.contentHtml,
        content.publishedAt?.getTime() ?? null,
        content.updatedAt?.getTime() ?? null,
        id,
      ],
    );
  }

  /** Moves a submission between states; false when it was not in one of `from`. */
  async setSubmissionStatus(
    id: string,
    status: SubmissionStatus,
    from: SubmissionStatus[],
    decidedByUserId: string | null = null,
  ): Promise<boolean> {
    const result = await this.#db.run(
      `UPDATE ap_submissions SET status = ?, decided_by_user_id = ?, decided_at = ?
       WHERE id = ? AND status IN (${from.map(() => '?').join(', ')})`,
      [status, decidedByUserId, Date.now(), id, ...from],
    );
    return result.changes > 0;
  }

  async deleteSubmission(id: string): Promise<void> {
    await this.#db.run('DELETE FROM ap_submissions WHERE id = ?', [id]);
  }

  // ---- edit grants received from remote authors (org side) ----

  async upsertRemoteGrant(
    input: Omit<RemoteGrantRow, 'id' | 'createdAt'>,
  ): Promise<RemoteGrantRow> {
    await this.#db.run(
      `INSERT INTO ap_remote_grants
         (id, grant_uri, offer_uri, org_actor_id, grantor_uri, api_url, post_url, title,
          operations_json, allowed_members_json, expires_at, revoked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (grant_uri) DO UPDATE SET offer_uri = excluded.offer_uri,
         api_url = excluded.api_url, post_url = excluded.post_url, title = excluded.title,
         operations_json = excluded.operations_json,
         allowed_members_json = excluded.allowed_members_json,
         expires_at = excluded.expires_at, revoked_at = excluded.revoked_at`,
      [
        crypto.randomUUID(),
        input.grantUri,
        input.offerUri,
        input.orgActorId,
        input.grantorUri,
        input.apiUrl,
        input.postUrl,
        input.title,
        JSON.stringify(input.operations),
        input.allowedMembers ? JSON.stringify(input.allowedMembers) : null,
        input.expiresAt,
        input.revokedAt,
        Date.now(),
      ],
    );
    const row = await this.#db.first<RawRemoteGrant>(
      'SELECT * FROM ap_remote_grants WHERE grant_uri = ?',
      [input.grantUri],
    );
    if (!row) throw new Error('remote grant insert failed');
    return toRemoteGrant(row);
  }

  async getRemoteGrant(id: string): Promise<RemoteGrantRow | null> {
    const row = await this.#db.first<RawRemoteGrant>(
      'SELECT * FROM ap_remote_grants WHERE id = ?',
      [id],
    );
    return row ? toRemoteGrant(row) : null;
  }

  async listRemoteGrants(orgActorIds: string[]): Promise<RemoteGrantRow[]> {
    if (orgActorIds.length === 0) return [];
    const rows = await this.#db.all<RawRemoteGrant>(
      `SELECT * FROM ap_remote_grants
       WHERE org_actor_id IN (${orgActorIds.map(() => '?').join(', ')})
       ORDER BY created_at DESC LIMIT 500`,
      orgActorIds,
    );
    return rows.map(toRemoteGrant);
  }

  /** Marks the grant named by the grantor's Offer as revoked. */
  async revokeRemoteGrantByOffer(
    offerUri: string,
    grantorUri: string,
    at: number,
  ): Promise<number> {
    const result = await this.#db.run(
      `UPDATE ap_remote_grants SET revoked_at = ?
       WHERE offer_uri = ? AND grantor_uri = ? AND revoked_at IS NULL`,
      [at, offerUri, grantorUri],
    );
    return result.changes;
  }

  async revokeRemoteGrant(id: string, at: number): Promise<void> {
    await this.#db.run(
      'UPDATE ap_remote_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
      [at, id],
    );
  }

  // ---- member collections of grantee orgs (author side) ----

  async getMemberCache(orgUri: string): Promise<{ members: string[]; fetchedAt: number } | null> {
    const row = await this.#db.first<{ members_json: string; fetched_at: number }>(
      'SELECT members_json, fetched_at FROM ap_member_cache WHERE org_uri = ?',
      [orgUri],
    );
    if (!row) return null;
    return { members: parseStringList(row.members_json) ?? [], fetchedAt: row.fetched_at };
  }

  async setMemberCache(orgUri: string, members: string[], fetchedAt: number): Promise<void> {
    await this.#db.run(
      `INSERT INTO ap_member_cache (org_uri, members_json, fetched_at) VALUES (?, ?, ?)
       ON CONFLICT (org_uri) DO UPDATE SET members_json = excluded.members_json,
         fetched_at = excluded.fetched_at`,
      [orgUri, JSON.stringify(members), fetchedAt],
    );
  }

  async deleteReactions(postId: string): Promise<void> {
    await this.#db.run('DELETE FROM ap_reactions WHERE post_id = ?', [postId]);
  }

  // ---- deleted actors (account deletion, design §3.1) ----

  /** Remembers a deleted local actor (a Tombstone from now on) and the posts to retract. */
  async recordDeletedActor(actorId: string, postIds: string[], at: number): Promise<void> {
    await this.#db.run(
      'INSERT OR IGNORE INTO ap_deleted_actors (actor_id, deleted_at) VALUES (?, ?)',
      [actorId, at],
    );
    // D1 binds at most 100 parameters per statement.
    for (let i = 0; i < postIds.length; i += 40) {
      const chunk = postIds.slice(i, i + 40);
      await this.#db.run(
        `INSERT OR IGNORE INTO ap_retractions (actor_id, post_id) VALUES ${chunk.map(() => '(?, ?)').join(', ')}`,
        chunk.flatMap((postId) => [actorId, postId]),
      );
    }
  }

  async getDeletedActor(actorId: string): Promise<{ deletedAt: number } | null> {
    const row = await this.#db.first<{ deleted_at: number }>(
      'SELECT deleted_at FROM ap_deleted_actors WHERE actor_id = ?',
      [actorId],
    );
    return row ? { deletedAt: row.deleted_at } : null;
  }

  async listRetractions(actorId: string, limit: number): Promise<string[]> {
    const rows = await this.#db.all<{ post_id: string }>(
      'SELECT post_id FROM ap_retractions WHERE actor_id = ? ORDER BY post_id LIMIT ?',
      [actorId, limit],
    );
    return rows.map((row) => row.post_id);
  }

  async deleteRetraction(actorId: string, postId: string): Promise<void> {
    await this.#db.run('DELETE FROM ap_retractions WHERE actor_id = ? AND post_id = ?', [
      actorId,
      postId,
    ]);
  }

  /**
   * Everything the plugin kept for a deleted actor: followers, settings, offers and listings,
   * what it received as an org, and finally its keys. Only the tombstone stays.
   */
  async purgeActor(actorId: string): Promise<void> {
    await this.#db.run('DELETE FROM ap_followers WHERE actor_id = ?', [actorId]);
    await this.#db.run('DELETE FROM ap_blog_settings WHERE actor_id = ?', [actorId]);
    await this.#db.run('DELETE FROM ap_placements WHERE actor_id = ?', [actorId]);
    await this.#db.run('DELETE FROM ap_submissions WHERE org_actor_id = ?', [actorId]);
    await this.#db.run('DELETE FROM ap_remote_grants WHERE org_actor_id = ?', [actorId]);
    await this.#db.run('DELETE FROM ap_retractions WHERE actor_id = ?', [actorId]);
    await this.#db.run('DELETE FROM ap_keys WHERE actor_id = ?', [actorId]);
  }

  async instanceUsage(): Promise<{ users: number; posts: number }> {
    const [users, posts] = await Promise.all([
      this.#db.first<{ n: number }>('SELECT count(*) AS n FROM actors'),
      this.#db.first<{ n: number }>(
        "SELECT count(*) AS n FROM posts WHERE published_revision_id IS NOT NULL AND deleted_at IS NULL AND federation_state = 'delivered'",
      ),
    ]);
    return { users: users?.n ?? 0, posts: posts?.n ?? 0 };
  }
}
