import { and, count, desc, eq, inArray, or, sql } from 'drizzle-orm';
import {
  hostMatchesDomain,
  hostnameOf,
  type DomainBlockRecord,
  type InboxItemRecord,
  type ModerationRepository,
  type ReportRecord,
  type UserBlockRecord,
} from '@m-ai-blog/core';
import * as schema from './schema/index.ts';
import type { AnyDatabase } from './repository.ts';

const { domainBlocks, follows, inboxItems, remoteActors, reports, userBlocks } = schema;

const remoteActorColumns = {
  id: remoteActors.id,
  uri: remoteActors.uri,
  handle: remoteActors.handle,
  host: remoteActors.host,
  type: remoteActors.type,
  displayName: remoteActors.displayName,
  url: remoteActors.url,
  inboxUrl: remoteActors.inboxUrl,
  sharedInboxUrl: remoteActors.sharedInboxUrl,
  softwareName: remoteActors.softwareName,
  fetchedAt: remoteActors.fetchedAt,
};

const isUniqueViolation = (error: unknown): boolean => {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    if (/UNIQUE constraint failed|SQLITE_CONSTRAINT_(UNIQUE|PRIMARYKEY)/.test(e.message))
      return true;
  }
  return false;
};

/** `remote_actors.host` is URL.host: it may carry a port (and a root dot). */
const hostOfColumn = (host: string): string | null => {
  try {
    return hostnameOf(new URL(`https://${host}`));
  } catch {
    return null;
  }
};

const likeEscape = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

// D1 binds at most 100 parameters per statement.
const CHUNK = 90;
const chunks = <T>(items: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
};

const first = <T>(rows: T[]): T | null => rows[0] ?? null;

export function createModerationRepository(db: AnyDatabase): ModerationRepository {
  const findOpenReport = async (reporterUserId: string, targetType: string, targetKey: string) =>
    first(
      await db
        .select()
        .from(reports)
        .where(
          and(
            eq(reports.reporterUserId, reporterUserId),
            eq(reports.targetType, targetType as ReportRecord['targetType']),
            eq(reports.targetKey, targetKey),
            eq(reports.status, 'open'),
          ),
        )
        .limit(1),
    ) as ReportRecord | null;

  return {
    async listUserBlocks(userId) {
      return (await db
        .select()
        .from(userBlocks)
        .where(eq(userBlocks.userId, userId))
        .orderBy(desc(userBlocks.createdAt))) as UserBlockRecord[];
    },

    async countUserBlocks(userId) {
      const rows = await db
        .select({ n: count() })
        .from(userBlocks)
        .where(eq(userBlocks.userId, userId));
      return rows[0]?.n ?? 0;
    },

    async insertUserBlock(input) {
      await db.insert(userBlocks).values(input).onConflictDoNothing();
      const row = first(
        await db
          .select()
          .from(userBlocks)
          .where(
            and(
              eq(userBlocks.userId, input.userId),
              eq(userBlocks.kind, input.kind),
              eq(userBlocks.value, input.value),
            ),
          )
          .limit(1),
      );
      if (!row) throw new Error('user block insert failed');
      return row as UserBlockRecord;
    },

    async deleteUserBlock(id, userId) {
      const rows = await db
        .delete(userBlocks)
        .where(and(eq(userBlocks.id, id), eq(userBlocks.userId, userId)))
        .returning();
      return (first(rows) as UserBlockRecord | null) ?? null;
    },

    async listDomainBlocks() {
      return (await db
        .select()
        .from(domainBlocks)
        .orderBy(desc(domainBlocks.createdAt))) as DomainBlockRecord[];
    },

    async insertDomainBlock(input) {
      try {
        const rows = await db.insert(domainBlocks).values(input).returning();
        return (first(rows) as DomainBlockRecord | null) ?? null;
      } catch (error) {
        if (isUniqueViolation(error)) return null;
        throw error;
      }
    },

    async deleteDomainBlock(id) {
      const rows = await db.delete(domainBlocks).where(eq(domainBlocks.id, id)).returning();
      return (first(rows) as DomainBlockRecord | null) ?? null;
    },

    async listRemoteActorsOnDomain(domain) {
      // Candidates by substring, then the exact host rule (subdomains, any port).
      const rows = await db
        .select(remoteActorColumns)
        .from(remoteActors)
        .where(sql`lower(${remoteActors.host}) LIKE ${`%${likeEscape(domain)}%`} ESCAPE '\\'`);
      return rows.filter((row) => {
        const host = hostOfColumn(row.host);
        return host !== null && hostMatchesDomain(host, domain);
      });
    },

    async deleteFollowsOfRemoteActors(remoteActorIds, userId) {
      let removed = 0;
      for (const ids of chunks(remoteActorIds)) {
        const rows = await db
          .delete(follows)
          .where(
            and(
              inArray(follows.remoteActorId, ids),
              userId ? eq(follows.followerUserId, userId) : undefined,
            ),
          )
          .returning({ id: follows.id });
        removed += rows.length;
      }
      return removed;
    },

    async deleteInboxItemsOfRemoteActors(actors, userId) {
      let removed = 0;
      for (const part of chunks(actors)) {
        const rows = await db
          .delete(inboxItems)
          .where(
            and(
              or(
                inArray(
                  inboxItems.remoteActorId,
                  part.map((a) => a.id),
                ),
                inArray(
                  inboxItems.authorUri,
                  part.map((a) => a.uri),
                ),
              ),
              userId ? eq(inboxItems.userId, userId) : undefined,
            ),
          )
          .returning({ id: inboxItems.id });
        removed += rows.length;
      }
      return removed;
    },

    async getInboxItem(id) {
      return (first(await db.select().from(inboxItems).where(eq(inboxItems.id, id)).limit(1)) ??
        null) as InboxItemRecord | null;
    },

    async insertReport(input, windows) {
      const id = crypto.randomUUID();
      const within = windows.map(
        (w) => sql`(SELECT count(*) FROM reports WHERE reporter_user_id = ${input.reporterUserId}
            AND created_at >= ${w.since.getTime()}) < ${w.max}`,
      );
      try {
        // One statement: the flood check, the duplicate check and the insert cannot interleave
        // with a concurrent report of the same user.
        await db.run(sql`
          INSERT INTO reports
            (id, reporter_user_id, target_type, target_key, post_id, blog_id, target_user_id,
             remote_actor_id, target_host, snapshot, reason, comment, status, created_at)
          SELECT ${id}, ${input.reporterUserId}, ${input.targetType}, ${input.targetKey},
                 ${input.postId}, ${input.blogId}, ${input.targetUserId}, ${input.remoteActorId},
                 ${input.targetHost}, ${input.snapshot ? JSON.stringify(input.snapshot) : null},
                 ${input.reason}, ${input.comment}, 'open', ${input.createdAt.getTime()}
          WHERE NOT EXISTS (
              SELECT 1 FROM reports WHERE reporter_user_id = ${input.reporterUserId}
                AND target_type = ${input.targetType} AND target_key = ${input.targetKey}
                AND status = 'open')
            ${within.length > 0 ? sql`AND ${sql.join(within, sql` AND `)}` : sql``}`);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
      const created = first(await db.select().from(reports).where(eq(reports.id, id)).limit(1));
      if (created) return { status: 'created', report: created as ReportRecord };
      const existing = await findOpenReport(
        input.reporterUserId,
        input.targetType,
        input.targetKey,
      );
      return existing ? { status: 'duplicate', report: existing } : { status: 'rate_limited' };
    },

    async getReport(id) {
      return (first(await db.select().from(reports).where(eq(reports.id, id)).limit(1)) ??
        null) as ReportRecord | null;
    },

    async listReports(query) {
      return (await db
        .select()
        .from(reports)
        .where(query.status ? eq(reports.status, query.status) : undefined)
        .orderBy(desc(reports.createdAt))
        .limit(query.limit)
        .offset(query.offset)) as ReportRecord[];
    },

    async countReports(status) {
      const rows = await db
        .select({ n: count() })
        .from(reports)
        .where(status ? eq(reports.status, status) : undefined);
      return rows[0]?.n ?? 0;
    },

    async closeReports(target, patch) {
      return (await db
        .update(reports)
        .set(patch)
        .where(
          and(
            eq(reports.targetType, target.targetType),
            eq(reports.targetKey, target.targetKey),
            eq(reports.status, 'open'),
          ),
        )
        .returning()) as ReportRecord[];
    },

    async forgetModerationUser(userId) {
      await db.delete(userBlocks).where(eq(userBlocks.userId, userId));
      await db.update(reports).set({ comment: null }).where(eq(reports.reporterUserId, userId));
    },

    async closeReportsOfDeletedBlog(blogId, at) {
      const closed = await db
        .update(reports)
        .set({
          status: 'resolved',
          resolutionAction: 'none',
          resolutionNote: ACCOUNT_DELETED_NOTE,
          resolvedAt: at,
        })
        .where(and(eq(reports.blogId, blogId), eq(reports.status, 'open')))
        .returning({ id: reports.id });
      await db.update(reports).set({ snapshot: null }).where(eq(reports.blogId, blogId));
      return closed.length;
    },
  };
}

/** Resolution note of reports closed because the reported blog went with its account. */
const ACCOUNT_DELETED_NOTE = '退会によりブログと記事が削除されたため、自動で閉じました。';
