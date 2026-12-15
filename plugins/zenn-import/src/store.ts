import type { PluginDatabase } from '@m-ai-blog/plugin-sdk';
import type { ImportWarning, SourceArticle, SourceKind } from './types.ts';

export type JobStatus = 'fetching' | 'preview' | 'running' | 'done' | 'failed' | 'cancelled';
export type ItemStatus =
  | 'pending'
  | 'ready'
  | 'selected'
  | 'importing'
  | 'imported'
  | 'approved'
  | 'skipped'
  | 'failed';
export type CanonicalMode = 'zenn' | 'self';

export interface JobOptions {
  /** Published articles: 'review' creates them awaiting approval, 'draft' as plain drafts. */
  publishedAs: 'review' | 'draft';
}

export interface JobRow {
  id: string;
  userId: string;
  agentClientId: string | null;
  blogId: string;
  sourceKind: SourceKind;
  sourceLabel: string;
  zennUsername: string | null;
  status: JobStatus;
  blobKey: string | null;
  total: number;
  fetched: number;
  processed: number;
  options: JobOptions;
  warnings: ImportWarning[];
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ItemRow extends Omit<SourceArticle, 'warnings'> {
  jobId: string;
  index: number;
  /** Images the import will copy (local files and Zenn CDN images). */
  imageCount: number;
  warnings: ImportWarning[];
  status: ItemStatus;
  targetSlug: string | null;
  canonical: CanonicalMode | null;
  postId: string | null;
  postStatus: string | null;
  error: string | null;
}

export interface ImportedPostRow {
  postId: string;
  blogId: string;
  jobId: string;
  originalUrl: string | null;
  canonical: CanonicalMode;
  originalPublishedAt: number | null;
  deliver: boolean;
  listInFeed: boolean;
  appliedAt: number | null;
}

type Raw = Record<string, unknown>;

const json = <T>(value: unknown, fallback: T): T => {
  if (typeof value !== 'string') return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

const s = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const n = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0));

const toJob = (r: Raw): JobRow => ({
  id: String(r.id),
  userId: String(r.user_id),
  agentClientId: s(r.agent_client_id),
  blogId: String(r.blog_id),
  sourceKind: String(r.source_kind) as SourceKind,
  sourceLabel: String(r.source_label),
  zennUsername: s(r.zenn_username),
  status: String(r.status) as JobStatus,
  blobKey: s(r.blob_key),
  total: n(r.total),
  fetched: n(r.fetched),
  processed: n(r.processed),
  options: json<JobOptions>(r.options_json, { publishedAs: 'review' }),
  warnings: json<ImportWarning[]>(r.warnings_json, []),
  error: s(r.error),
  createdAt: n(r.created_at),
  updatedAt: n(r.updated_at),
});

const toItem = (r: Raw): ItemRow => ({
  jobId: String(r.job_id),
  index: n(r.idx),
  kind: r.kind === 'book' ? 'book' : 'article',
  slug: String(r.slug),
  title: String(r.title),
  emoji: s(r.emoji),
  articleType: r.article_type === 'tech' || r.article_type === 'idea' ? r.article_type : null,
  topics: json<string[]>(r.topics_json, []),
  published: n(r.published) === 1,
  publishedAt: s(r.published_at),
  originalUrl: s(r.original_url),
  bodyMd: s(r.body_md),
  imageCount: n(r.image_count),
  warnings: json<ImportWarning[]>(r.warnings_json, []),
  status: String(r.status) as ItemStatus,
  targetSlug: s(r.target_slug),
  canonical: r.canonical === 'zenn' || r.canonical === 'self' ? r.canonical : null,
  postId: s(r.post_id),
  postStatus: s(r.post_status),
  error: s(r.error),
});

const toImported = (r: Raw): ImportedPostRow => ({
  postId: String(r.post_id),
  blogId: String(r.blog_id),
  jobId: String(r.job_id),
  originalUrl: s(r.original_url),
  canonical: r.canonical === 'zenn' ? 'zenn' : 'self',
  originalPublishedAt: r.original_published_at === null ? null : n(r.original_published_at),
  deliver: n(r.deliver) === 1,
  listInFeed: n(r.list_in_feed) === 1,
  appliedAt: r.applied_at === null || r.applied_at === undefined ? null : n(r.applied_at),
});

/** Columns of an item without the body (list views). */
const ITEM_COLUMNS =
  'job_id, idx, kind, slug, title, emoji, article_type, topics_json, published, published_at, original_url, NULL AS body_md, image_count, warnings_json, status, target_slug, canonical, post_id, post_status, error, (body_md IS NOT NULL) AS has_body';

export class ImportStore {
  readonly #db: PluginDatabase;

  constructor(db: PluginDatabase) {
    this.#db = db;
  }

  async insertJob(job: Omit<JobRow, 'updatedAt'>): Promise<void> {
    await this.#db.run(
      `INSERT INTO zenn_import_jobs (id, user_id, agent_client_id, blog_id, source_kind, source_label,
        zenn_username, status, blob_key, total, fetched, processed, options_json, warnings_json, error,
        created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        job.id,
        job.userId,
        job.agentClientId,
        job.blogId,
        job.sourceKind,
        job.sourceLabel,
        job.zennUsername,
        job.status,
        job.blobKey,
        job.total,
        job.fetched,
        job.processed,
        JSON.stringify(job.options),
        JSON.stringify(job.warnings),
        job.error,
        job.createdAt,
        job.createdAt,
      ],
    );
  }

  async getJob(id: string): Promise<JobRow | null> {
    const row = await this.#db.first<Raw>('SELECT * FROM zenn_import_jobs WHERE id = ?', [id]);
    return row ? toJob(row) : null;
  }

  async listJobs(userId: string, blogId: string, limit = 10): Promise<JobRow[]> {
    const rows = await this.#db.all<Raw>(
      `SELECT * FROM zenn_import_jobs WHERE user_id = ? AND blog_id = ? AND status <> 'cancelled'
       ORDER BY created_at DESC LIMIT ?`,
      [userId, blogId, limit],
    );
    return rows.map(toJob);
  }

  /** Jobs of the user that are still working (fetching bodies or importing). */
  async activeJobs(userId: string): Promise<JobRow[]> {
    const rows = await this.#db.all<Raw>(
      `SELECT * FROM zenn_import_jobs WHERE user_id = ? AND status IN ('fetching', 'running')`,
      [userId],
    );
    return rows.map(toJob);
  }

  async openPreviews(userId: string): Promise<JobRow[]> {
    const rows = await this.#db.all<Raw>(
      `SELECT * FROM zenn_import_jobs WHERE user_id = ? AND status = 'preview'`,
      [userId],
    );
    return rows.map(toJob);
  }

  /** Compare-and-set of the status (false when the job was not in one of `from`). */
  async setStatus(
    id: string,
    to: JobStatus,
    from: JobStatus[],
    now: number,
    extra: {
      error?: string | null;
      total?: number;
      options?: JobOptions;
      blobKey?: string | null;
      /** Who runs the job from now on (null: the user's web session). */
      agentClientId?: string | null;
    } = {},
  ): Promise<boolean> {
    const sets = ['status = ?', 'updated_at = ?'];
    const params: unknown[] = [to, now];
    if (extra.error !== undefined) {
      sets.push('error = ?');
      params.push(extra.error);
    }
    if (extra.total !== undefined) {
      sets.push('total = ?', 'processed = 0');
      params.push(extra.total);
    }
    if (extra.options !== undefined) {
      sets.push('options_json = ?');
      params.push(JSON.stringify(extra.options));
    }
    if (extra.blobKey !== undefined) {
      sets.push('blob_key = ?');
      params.push(extra.blobKey);
    }
    if (extra.agentClientId !== undefined) {
      sets.push('agent_client_id = ?');
      params.push(extra.agentClientId);
    }
    const { changes } = await this.#db.run(
      `UPDATE zenn_import_jobs SET ${sets.join(', ')} WHERE id = ? AND status IN (${from.map(() => '?').join(', ')})`,
      [...params, id, ...from],
    );
    return changes > 0;
  }

  async bumpCounter(id: string, column: 'fetched' | 'processed', by: number, now: number) {
    await this.#db.run(
      `UPDATE zenn_import_jobs SET ${column} = ${column} + ?, updated_at = ? WHERE id = ?`,
      [by, now, id],
    );
  }

  /** Several rows per statement: D1 binds at most 100 parameters (15 per row here). */
  async insertItems(
    jobId: string,
    items: Array<SourceArticle & { imageCount: number }>,
  ): Promise<void> {
    const ROWS = 6;
    for (let start = 0; start < items.length; start += ROWS) {
      const chunk = items.slice(start, start + ROWS);
      const params = chunk.flatMap((item, i) => [
        jobId,
        start + i,
        item.kind,
        item.slug,
        item.title,
        item.emoji,
        item.articleType,
        JSON.stringify(item.topics),
        item.published ? 1 : 0,
        item.publishedAt,
        item.originalUrl,
        item.bodyMd,
        item.imageCount,
        JSON.stringify(item.warnings),
        item.kind === 'book' ? 'skipped' : item.bodyMd === null ? 'pending' : 'ready',
      ]);
      await this.#db.run(
        `INSERT INTO zenn_import_items (job_id, idx, kind, slug, title, emoji, article_type, topics_json,
          published, published_at, original_url, body_md, image_count, warnings_json, status)
         VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
        params,
      );
    }
  }

  /** Every item of a job without bodies; `hasBody` tells whether the body is there. */
  async listItems(jobId: string): Promise<Array<ItemRow & { hasBody: boolean }>> {
    const rows = await this.#db.all<Raw>(
      `SELECT ${ITEM_COLUMNS} FROM zenn_import_items WHERE job_id = ? ORDER BY idx`,
      [jobId],
    );
    return rows.map((r) => ({ ...toItem(r), hasBody: n(r.has_body) === 1 }));
  }

  async getItem(jobId: string, index: number): Promise<ItemRow | null> {
    const row = await this.#db.first<Raw>(
      'SELECT * FROM zenn_import_items WHERE job_id = ? AND idx = ?',
      [jobId, index],
    );
    return row ? toItem(row) : null;
  }

  async nextItems(jobId: string, status: ItemStatus, limit: number): Promise<ItemRow[]> {
    const rows = await this.#db.all<Raw>(
      'SELECT * FROM zenn_import_items WHERE job_id = ? AND status = ? ORDER BY idx LIMIT ?',
      [jobId, status, limit],
    );
    return rows.map(toItem);
  }

  async countItems(jobId: string, status: ItemStatus): Promise<number> {
    const row = await this.#db.first<{ c: number }>(
      'SELECT COUNT(*) AS c FROM zenn_import_items WHERE job_id = ? AND status = ?',
      [jobId, status],
    );
    return n(row?.c);
  }

  async updateItem(
    jobId: string,
    index: number,
    patch: Partial<{
      title: string;
      topics: string[];
      bodyMd: string | null;
      imageCount: number;
      warnings: ImportWarning[];
      status: ItemStatus;
      targetSlug: string | null;
      canonical: CanonicalMode | null;
      postId: string | null;
      postStatus: string | null;
      error: string | null;
    }>,
  ): Promise<void> {
    const columns: Record<string, unknown> = {};
    if (patch.title !== undefined) columns.title = patch.title;
    if (patch.topics !== undefined) columns.topics_json = JSON.stringify(patch.topics);
    if (patch.bodyMd !== undefined) columns.body_md = patch.bodyMd;
    if (patch.imageCount !== undefined) columns.image_count = patch.imageCount;
    if (patch.warnings !== undefined) columns.warnings_json = JSON.stringify(patch.warnings);
    if (patch.status !== undefined) columns.status = patch.status;
    if (patch.targetSlug !== undefined) columns.target_slug = patch.targetSlug;
    if (patch.canonical !== undefined) columns.canonical = patch.canonical;
    if (patch.postId !== undefined) columns.post_id = patch.postId;
    if (patch.postStatus !== undefined) columns.post_status = patch.postStatus;
    if (patch.error !== undefined) columns.error = patch.error;
    const keys = Object.keys(columns);
    if (keys.length === 0) return;
    await this.#db.run(
      `UPDATE zenn_import_items SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE job_id = ? AND idx = ?`,
      [...keys.map((k) => columns[k]), jobId, index],
    );
  }

  /** Claims an item for import (false when another run already took it). */
  async claimItem(jobId: string, index: number): Promise<boolean> {
    const { changes } = await this.#db.run(
      `UPDATE zenn_import_items SET status = 'importing' WHERE job_id = ? AND idx = ? AND status = 'selected'`,
      [jobId, index],
    );
    return changes > 0;
  }

  /** Items whose import never finished (a crashed run) count as failed. */
  async failUnfinished(jobId: string): Promise<void> {
    await this.#db.run(
      `UPDATE zenn_import_items SET status = 'failed', error = 'interrupted' WHERE job_id = ? AND status IN ('importing', 'selected')`,
      [jobId],
    );
  }

  /** Bodies are only needed until the import ran; keep the list for the result view. */
  async dropBodies(jobId: string): Promise<void> {
    await this.#db.run('UPDATE zenn_import_items SET body_md = NULL WHERE job_id = ?', [jobId]);
  }

  async deleteJob(jobId: string): Promise<void> {
    await this.#db.run('DELETE FROM zenn_import_items WHERE job_id = ?', [jobId]);
    await this.#db.run('DELETE FROM zenn_import_jobs WHERE id = ?', [jobId]);
  }

  /** Every slug the blog uses, deleted posts included (the unique index covers them). */
  async blogSlugs(blogId: string): Promise<Set<string>> {
    const rows = await this.#db.all<{ slug: string }>('SELECT slug FROM posts WHERE blog_id = ?', [
      blogId,
    ]);
    return new Set(rows.map((r) => r.slug));
  }

  async insertImportedPost(row: Omit<ImportedPostRow, 'appliedAt'>, now: number): Promise<void> {
    await this.#db.run(
      `INSERT INTO zenn_import_posts (post_id, blog_id, job_id, original_url, canonical,
        original_published_at, deliver, list_in_feed, applied_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      [
        row.postId,
        row.blogId,
        row.jobId,
        row.originalUrl,
        row.canonical,
        row.originalPublishedAt,
        row.deliver ? 1 : 0,
        row.listInFeed ? 1 : 0,
        now,
      ],
    );
  }

  async getImportedPost(postId: string): Promise<ImportedPostRow | null> {
    const row = await this.#db.first<Raw>('SELECT * FROM zenn_import_posts WHERE post_id = ?', [
      postId,
    ]);
    return row ? toImported(row) : null;
  }

  async setDelivery(postId: string, deliver: boolean, listInFeed: boolean): Promise<void> {
    await this.#db.run(
      'UPDATE zenn_import_posts SET deliver = ?, list_in_feed = ? WHERE post_id = ?',
      [deliver ? 1 : 0, listInFeed ? 1 : 0, postId],
    );
  }

  async markApplied(postId: string, now: number): Promise<void> {
    await this.#db.run('UPDATE zenn_import_posts SET applied_at = ? WHERE post_id = ?', [
      now,
      postId,
    ]);
  }

  async feedListed(blogId: string | null, limit: number): Promise<string[]> {
    const rows = await this.#db.all<{ post_id: string }>(
      blogId
        ? 'SELECT post_id FROM zenn_import_posts WHERE blog_id = ? AND list_in_feed = 1 AND deliver = 0 ORDER BY created_at DESC LIMIT ?'
        : 'SELECT post_id FROM zenn_import_posts WHERE list_in_feed = 1 AND deliver = 0 ORDER BY created_at DESC LIMIT ?',
      blogId ? [blogId, limit] : [limit],
    );
    return rows.map((r) => r.post_id);
  }

  /** Imported posts whose canonical copy is the original on Zenn. */
  async externalCanonical(): Promise<string[]> {
    const rows = await this.#db.all<{ post_id: string }>(
      "SELECT post_id FROM zenn_import_posts WHERE canonical = 'zenn' AND original_url LIKE 'https://%'",
    );
    return rows.map((r) => r.post_id);
  }

  async removeImportedPost(postId: string): Promise<void> {
    await this.#db.run('DELETE FROM zenn_import_posts WHERE post_id = ?', [postId]);
  }
}
