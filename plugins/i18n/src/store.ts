import type { PluginDatabase } from '@m-ai-blog/plugin-sdk';

/** A post's language and translation group. The group id is the source post's id. */
export interface PostLocaleRow {
  postId: string;
  blogId: string;
  locale: string;
  translationGroupId: string;
}

interface RawRow {
  post_id: string;
  blog_id: string;
  locale: string;
  translation_group_id: string;
}

const toRow = (raw: RawRow): PostLocaleRow => ({
  postId: raw.post_id,
  blogId: raw.blog_id,
  locale: raw.locale,
  translationGroupId: raw.translation_group_id,
});

const COLUMNS = 'post_id, blog_id, locale, translation_group_id';

export class I18nStore {
  readonly #db: PluginDatabase;

  constructor(db: PluginDatabase) {
    this.#db = db;
  }

  async get(postId: string): Promise<PostLocaleRow | null> {
    const raw = await this.#db.first<RawRow>(
      `SELECT ${COLUMNS} FROM i18n_post_locales WHERE post_id = ?`,
      [postId],
    );
    return raw ? toRow(raw) : null;
  }

  /** Rows of every group with two or more posts (one query, for the sitemap). */
  async groupsWithTranslations(): Promise<PostLocaleRow[]> {
    const rows = await this.#db.all<RawRow>(
      `SELECT ${COLUMNS} FROM i18n_post_locales WHERE translation_group_id IN (
         SELECT translation_group_id FROM i18n_post_locales
         GROUP BY translation_group_id HAVING COUNT(*) > 1
       ) ORDER BY translation_group_id, post_id = translation_group_id DESC, created_at, locale`,
    );
    return rows.map(toRow);
  }

  async group(groupId: string): Promise<PostLocaleRow[]> {
    const rows = await this.#db.all<RawRow>(
      `SELECT ${COLUMNS} FROM i18n_post_locales WHERE translation_group_id = ? ORDER BY post_id = translation_group_id DESC, created_at, locale`,
      [groupId],
    );
    return rows.map(toRow);
  }

  /** Inserts or moves a post; false when the group already has a post in that locale. */
  async put(row: PostLocaleRow, now: number): Promise<boolean> {
    const taken = await this.#db.first<{ post_id: string }>(
      'SELECT post_id FROM i18n_post_locales WHERE translation_group_id = ? AND locale = ? AND post_id <> ?',
      [row.translationGroupId, row.locale, row.postId],
    );
    if (taken) return false;
    try {
      await this.#db.run(
        `INSERT INTO i18n_post_locales (${COLUMNS}, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (post_id) DO UPDATE SET locale = excluded.locale,
           translation_group_id = excluded.translation_group_id`,
        [row.postId, row.blogId, row.locale, row.translationGroupId, now],
      );
    } catch (error) {
      // The unique (group, locale) index lost a race with a concurrent insert.
      if (/unique/i.test(String(error))) return false;
      throw error;
    }
    return true;
  }

  async remove(postId: string): Promise<void> {
    await this.#db.run('DELETE FROM i18n_post_locales WHERE post_id = ?', [postId]);
  }
}
