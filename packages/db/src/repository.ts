import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import {
  DomainError,
  type ActorRecord,
  type AgentPolicyRecord,
  type AssetRecord,
  type BlogRecord,
  type InstanceSettingsRecord,
  type PostRecord,
  type Repository,
  type RevisionRecord,
} from '@m-ai-blog/core';
import * as schema from './schema/index.ts';
import { createMembershipRepository } from './membership-repository.ts';
import { createNotificationRepository } from './notification-repository.ts';
import { createSiteRepository } from './site-repository.ts';
import { createFollowRepository } from './follow-repository.ts';
import { createEditGrantRepository } from './edit-grant-repository.ts';
import { createModerationRepository } from './moderation-repository.ts';
import { createAccountRepository } from './account-repository.ts';
import { createContactRepository } from './contact-repository.ts';
import { createReactionRepository } from './reaction-repository.ts';
import { createSearchRepository } from './search-repository.ts';

// Both the D1 driver and the sqlite-proxy test driver satisfy this.
// oxlint-disable-next-line typescript/no-explicit-any
export type AnyDatabase = BaseSQLiteDatabase<'async', any, typeof schema>;

const {
  actors,
  agentPolicies,
  approvals,
  assets,
  auditLog,
  blogs,
  instanceSettings,
  orgMembers,
  orgs,
  posts,
  revisions,
  suggestions,
  uploadTokens,
  users,
} = schema;

const suggestionColumns = {
  id: suggestions.id,
  blogId: suggestions.blogId,
  revisionId: suggestions.revisionId,
  rangeStart: suggestions.rangeStart,
  rangeEnd: suggestions.rangeEnd,
  originalText: suggestions.originalText,
  replacement: suggestions.replacement,
  comment: suggestions.comment,
  status: suggestions.status,
  authorKind: suggestions.authorKind,
  authorUserId: suggestions.authorUserId,
  agentClientId: suggestions.agentClientId,
  resolvedByUserId: suggestions.resolvedByUserId,
  resolvedAt: suggestions.resolvedAt,
  appliedRevisionId: suggestions.appliedRevisionId,
  createdAt: suggestions.createdAt,
};

const toAgentPolicy = (row: typeof agentPolicies.$inferSelect): AgentPolicyRecord => ({
  blogId: row.blogId,
  autoPublishEnabled: row.autoPublishEnabled,
  dailyLimit: row.dailyLimit,
  allowedTopics: row.allowedTopics ?? null,
  allowedClientIds: row.allowedClientIds ?? null,
  graceMinutes: row.graceMinutes,
  agentSitePublish: row.agentSitePublish,
  allowAgentExpedite: row.allowAgentExpedite,
  dailyDraftLimit: row.dailyDraftLimit,
  dailyReviewLimit: row.dailyReviewLimit,
  dailyUploadLimit: row.dailyUploadLimit,
  dailyImportLimit: row.dailyImportLimit,
  updatedAt: row.updatedAt,
});

const actorColumns = {
  id: actors.id,
  kind: actors.kind,
  handle: actors.handle,
  displayName: actors.displayName,
  summary: actors.summary,
  userId: actors.userId,
};

const isUniqueViolation = (error: unknown): boolean => {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    if (/UNIQUE constraint failed|SQLITE_CONSTRAINT_(UNIQUE|PRIMARYKEY)/.test(e.message))
      return true;
  }
  return false;
};

async function conflictOnUnique<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new DomainError('conflict', `${what} already exists`, { reason: `${what}_taken` });
    }
    throw error;
  }
}

const first = <T>(rows: T[]): T | null => rows[0] ?? null;

const must = <T>(row: T | null | undefined, what: string): T => {
  if (!row) throw new DomainError('not_found', `${what} not found`);
  return row;
};

const toSettings = (row: typeof instanceSettings.$inferSelect): InstanceSettingsRecord => ({
  name: row.name,
  registrationMode: row.registrationMode,
  revisionDisplayDefault: row.revisionDisplayDefault,
  revisionDisplayCap: row.revisionDisplayCap,
  revisionShowEditor: row.revisionShowEditor,
  revisionShowAiInvolvement: row.revisionShowAiInvolvement,
  publishGraceMinutes: row.publishGraceMinutes,
  allowAgentExpedite: row.allowAgentExpedite,
  agentDailyDrafts: row.agentDailyDrafts,
  agentDailyReviews: row.agentDailyReviews,
  agentDailyPublishes: row.agentDailyPublishes,
  agentDailyUploads: row.agentDailyUploads,
  agentDailyImports: row.agentDailyImports,
});

export function createRepository(db: AnyDatabase): Repository {
  const getSettingsRow = async () =>
    first(await db.select().from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1));

  return {
    ...createSiteRepository(db),
    ...createFollowRepository(db),
    ...createEditGrantRepository(db),
    ...createNotificationRepository(db),
    ...createMembershipRepository(db),
    ...createModerationRepository(db),
    ...createAccountRepository(db),
    ...createContactRepository(db),
    ...createReactionRepository(db),
    ...createSearchRepository(db),

    async getInstanceSettings() {
      let row = await getSettingsRow();
      if (!row) {
        await db.insert(instanceSettings).values({ id: 1 }).onConflictDoNothing();
        row = must(await getSettingsRow(), 'instance settings');
      }
      return toSettings(row);
    },

    async updateInstanceSettings(patch) {
      await this.getInstanceSettings();
      const rows = await db
        .update(instanceSettings)
        .set(patch)
        .where(eq(instanceSettings.id, 1))
        .returning();
      return toSettings(must(first(rows), 'instance settings'));
    },

    async getUser(id) {
      return first(
        await db
          .select({ id: users.id, name: users.name, role: users.role, status: users.status })
          .from(users)
          .where(eq(users.id, id))
          .limit(1),
      );
    },

    async findUserByEmail(email) {
      return first(
        await db
          .select({ id: users.id, name: users.name, role: users.role, status: users.status })
          .from(users)
          .where(sql`lower(${users.email}) = lower(${email})`)
          .limit(1),
      );
    },

    async getActor(id) {
      return first(await db.select(actorColumns).from(actors).where(eq(actors.id, id)).limit(1));
    },

    async getActors(ids) {
      if (ids.length === 0) return [];
      return db.select(actorColumns).from(actors).where(inArray(actors.id, ids));
    },

    async findActorByHandle(handle) {
      return first(
        await db
          .select(actorColumns)
          .from(actors)
          .where(sql`lower(${actors.handle}) = lower(${handle})`)
          .limit(1),
      );
    },

    async findActorByUserId(userId) {
      return first(
        await db.select(actorColumns).from(actors).where(eq(actors.userId, userId)).limit(1),
      );
    },

    async createActor(input) {
      const rows = await conflictOnUnique('handle', () =>
        db
          .insert(actors)
          .values({
            kind: input.kind,
            handle: input.handle,
            displayName: input.displayName,
            summary: input.summary ?? null,
            userId: input.userId,
          })
          .returning(actorColumns),
      );
      return must(first(rows), 'actor') satisfies ActorRecord;
    },

    async createOrg(input) {
      await db.insert(orgs).values(input);
    },

    async addOrgMember(input) {
      await db
        .insert(orgMembers)
        .values(input)
        .onConflictDoUpdate({
          target: [orgMembers.orgActorId, orgMembers.userId],
          set: { role: input.role },
        });
    },

    async getOrgRole(orgActorId, userId) {
      const row = first(
        await db
          .select({ role: orgMembers.role })
          .from(orgMembers)
          .where(and(eq(orgMembers.orgActorId, orgActorId), eq(orgMembers.userId, userId)))
          .limit(1),
      );
      return row?.role ?? null;
    },

    async listOrgMemberships(userId) {
      return db
        .select({ orgActorId: orgMembers.orgActorId, role: orgMembers.role })
        .from(orgMembers)
        .where(eq(orgMembers.userId, userId));
    },

    async listOrgMembers(orgActorId) {
      return db
        .select({
          orgActorId: orgMembers.orgActorId,
          userId: orgMembers.userId,
          role: orgMembers.role,
          name: users.name,
          email: users.email,
          createdAt: orgMembers.createdAt,
        })
        .from(orgMembers)
        .innerJoin(users, eq(users.id, orgMembers.userId))
        .where(eq(orgMembers.orgActorId, orgActorId))
        .orderBy(asc(orgMembers.createdAt));
    },

    async getBlog(id) {
      return first(await db.select().from(blogs).where(eq(blogs.id, id)).limit(1));
    },

    async getBlogByActorId(actorId) {
      return first(await db.select().from(blogs).where(eq(blogs.actorId, actorId)).limit(1));
    },

    async listBlogsByActorIds(actorIds) {
      if (actorIds.length === 0) return [];
      return db.select().from(blogs).where(inArray(blogs.actorId, actorIds));
    },

    async createBlog(input) {
      const rows = await conflictOnUnique('blog', () =>
        db
          .insert(blogs)
          .values({
            actorId: input.actorId,
            title: input.title,
            description: input.description ?? null,
          })
          .returning(),
      );
      return must(first(rows), 'blog') satisfies BlogRecord;
    },

    async updateBlog(id, patch) {
      if (Object.keys(patch).length === 0) return must(await this.getBlog(id), 'blog');
      const rows = await db.update(blogs).set(patch).where(eq(blogs.id, id)).returning();
      return must(first(rows), 'blog');
    },

    async getPost(id) {
      return first(await db.select().from(posts).where(eq(posts.id, id)).limit(1));
    },

    async getPostBySlug(blogId, slug) {
      return first(
        await db
          .select()
          .from(posts)
          .where(and(eq(posts.blogId, blogId), eq(posts.slug, slug)))
          .limit(1),
      );
    },

    async createPost(input) {
      const rows = await conflictOnUnique('slug', () => db.insert(posts).values(input).returning());
      return must(first(rows), 'post') satisfies PostRecord;
    },

    async updatePost(id, patch, guard) {
      const conditions: SQL[] = [eq(posts.id, id)];
      if (guard?.headRevisionId !== undefined) {
        conditions.push(
          guard.headRevisionId === null
            ? isNull(posts.headRevisionId)
            : eq(posts.headRevisionId, guard.headRevisionId),
        );
      }
      if (guard?.status) conditions.push(inArray(posts.status, guard.status));
      if (guard?.federationState) {
        const states = guard.federationState.filter((s) => s !== null);
        const either: SQL[] = [];
        if (states.length > 0) either.push(inArray(posts.federationState, states));
        if (guard.federationState.includes(null)) either.push(isNull(posts.federationState));
        conditions.push(either.length > 0 ? or(...either)! : sql`0`);
      }
      const rows = await conflictOnUnique('slug', () =>
        db
          .update(posts)
          .set({ ...patch, updatedAt: new Date() })
          .where(and(...conditions))
          .returning(),
      );
      return first(rows);
    },

    async listPosts(query) {
      const conditions: SQL[] = [eq(posts.blogId, query.blogId), isNull(posts.deletedAt)];
      if (query.visibility === 'published') conditions.push(isNotNull(posts.publishedRevisionId));
      if (query.visibility === 'drafts') conditions.push(ne(posts.status, 'published'));
      return db
        .select()
        .from(posts)
        .where(and(...conditions))
        .orderBy(
          query.visibility === 'published' ? desc(posts.publishedAt) : desc(posts.updatedAt),
          desc(posts.createdAt),
        )
        .limit(query.limit)
        .offset(query.offset);
    },

    async listPublishedEntries(query) {
      const conditions: SQL[] = [isNull(posts.deletedAt)];
      if (query.blogId) conditions.push(eq(posts.blogId, query.blogId));
      if (query.federatedOnly) conditions.push(eq(posts.federationState, 'delivered'));
      if (query.postIds) {
        conditions.push(query.postIds.length > 0 ? inArray(posts.id, query.postIds) : sql`0`);
      }
      return db
        .select({ post: posts, revision: revisions, actor: actorColumns })
        .from(posts)
        .innerJoin(revisions, eq(revisions.id, posts.publishedRevisionId))
        .innerJoin(actors, eq(actors.id, posts.ownerActorId))
        .where(and(...conditions))
        .orderBy(desc(posts.publishedAt), desc(revisions.publishedAt))
        .limit(query.limit);
    },

    async listPublicPostRefs(query) {
      const conditions: SQL[] = [isNull(posts.deletedAt)];
      if (query.deliveredOnly) conditions.push(eq(posts.federationState, 'delivered'));
      if (query.postIds) {
        conditions.push(query.postIds.length > 0 ? inArray(posts.id, query.postIds) : sql`0`);
      }
      const rows = await db
        .select({
          id: posts.id,
          blogId: posts.blogId,
          handle: actors.handle,
          slug: posts.slug,
          federationState: posts.federationState,
          revisionPublishedAt: revisions.publishedAt,
          postPublishedAt: posts.publishedAt,
          revisionCreatedAt: revisions.createdAt,
        })
        .from(posts)
        .innerJoin(revisions, eq(revisions.id, posts.publishedRevisionId))
        .innerJoin(blogs, eq(blogs.id, posts.blogId))
        .innerJoin(actors, eq(actors.id, blogs.actorId))
        .where(and(...conditions))
        .orderBy(asc(posts.id))
        .limit(query.limit)
        .offset(query.offset ?? 0);
      return rows.map((row) => ({
        id: row.id,
        blogId: row.blogId,
        handle: row.handle,
        slug: row.slug,
        federationState: row.federationState,
        lastModified: row.revisionPublishedAt ?? row.postPublishedAt ?? row.revisionCreatedAt,
      }));
    },

    async countDeliveredPosts() {
      const rows = await db
        .select({ n: count() })
        .from(posts)
        .innerJoin(revisions, eq(revisions.id, posts.publishedRevisionId))
        .where(and(isNull(posts.deletedAt), eq(posts.federationState, 'delivered')));
      return rows[0]?.n ?? 0;
    },

    async listDeliveredBlogs() {
      const lastModified = sql<number>`max(coalesce(${revisions.publishedAt}, ${posts.publishedAt}, ${revisions.createdAt}))`;
      const rows = await db
        .select({ blogId: blogs.id, handle: actors.handle, lastModified })
        .from(posts)
        .innerJoin(revisions, eq(revisions.id, posts.publishedRevisionId))
        .innerJoin(blogs, eq(blogs.id, posts.blogId))
        .innerJoin(actors, eq(actors.id, blogs.actorId))
        .where(and(isNull(posts.deletedAt), eq(posts.federationState, 'delivered')))
        .groupBy(blogs.id, actors.handle)
        .orderBy(asc(actors.handle));
      return rows.map((row) => ({
        blogId: row.blogId,
        handle: row.handle,
        lastModified: new Date(Number(row.lastModified)),
      }));
    },

    async getRevision(id) {
      return first(await db.select().from(revisions).where(eq(revisions.id, id)).limit(1));
    },

    async getRevisions(ids) {
      if (ids.length === 0) return [];
      return db.select().from(revisions).where(inArray(revisions.id, ids));
    },

    async listRevisions(postId) {
      return db
        .select()
        .from(revisions)
        .where(eq(revisions.postId, postId))
        .orderBy(revisions.number);
    },

    async insertRevision(input) {
      const rows = await conflictOnUnique('revision', () =>
        db.insert(revisions).values(input).returning(),
      );
      return must(first(rows), 'revision') satisfies RevisionRecord;
    },

    async deleteRevision(id) {
      await db.delete(revisions).where(eq(revisions.id, id));
    },

    async updateRevision(id, patch) {
      const rows = await db.update(revisions).set(patch).where(eq(revisions.id, id)).returning();
      return must(first(rows), 'revision');
    },

    async insertApproval(input) {
      const rows = await db.insert(approvals).values(input).returning();
      return must(first(rows), 'approval');
    },

    async findActiveApproval(revisionId) {
      return first(
        await db
          .select()
          .from(approvals)
          .where(and(eq(approvals.revisionId, revisionId), isNull(approvals.invalidatedAt)))
          .orderBy(desc(approvals.approvedAt))
          .limit(1),
      );
    },

    async invalidateApprovals(postId, at) {
      const rows = await db
        .update(approvals)
        .set({ invalidatedAt: at })
        .where(
          and(
            isNull(approvals.invalidatedAt),
            inArray(
              approvals.revisionId,
              db.select({ id: revisions.id }).from(revisions).where(eq(revisions.postId, postId)),
            ),
          ),
        )
        .returning({ id: approvals.id });
      return rows.length;
    },

    async insertAsset(input) {
      const rows = await db.insert(assets).values(input).returning();
      return must(first(rows), 'asset') satisfies AssetRecord;
    },

    async getAsset(id) {
      return first(await db.select().from(assets).where(eq(assets.id, id)).limit(1));
    },

    async getAssetByKey(key) {
      return first(await db.select().from(assets).where(eq(assets.r2Key, key)).limit(1));
    },

    async updateAsset(id, patch) {
      const rows = await db.update(assets).set(patch).where(eq(assets.id, id)).returning();
      return must(first(rows), 'asset');
    },

    async listAssets(blogId) {
      return db
        .select()
        .from(assets)
        .where(eq(assets.blogId, blogId))
        .orderBy(desc(assets.createdAt));
    },

    async deleteAsset(id) {
      await db.delete(assets).where(eq(assets.id, id));
    },

    async insertUploadToken(input) {
      await db.insert(uploadTokens).values(input);
    },

    async getUploadToken(tokenHash) {
      return first(
        await db
          .select({
            tokenHash: uploadTokens.tokenHash,
            assetId: uploadTokens.assetId,
            blogId: uploadTokens.blogId,
            mime: uploadTokens.mime,
            size: uploadTokens.size,
            expiresAt: uploadTokens.expiresAt,
            usedAt: uploadTokens.usedAt,
          })
          .from(uploadTokens)
          .where(eq(uploadTokens.tokenHash, tokenHash))
          .limit(1),
      );
    },

    async consumeUploadToken(tokenHash, at) {
      const rows = await db
        .update(uploadTokens)
        .set({ usedAt: at })
        .where(
          and(
            eq(uploadTokens.tokenHash, tokenHash),
            isNull(uploadTokens.usedAt),
            sql`${uploadTokens.expiresAt} > ${at.getTime()}`,
          ),
        )
        .returning({ tokenHash: uploadTokens.tokenHash });
      return rows.length === 1;
    },

    async insertAudit(entry) {
      await db.insert(auditLog).values({
        blogId: entry.blogId,
        actorUserId: entry.actorUserId,
        actorUri: entry.actorUri ?? null,
        agentClientId: entry.agentClientId ?? null,
        grantId: entry.grantId ?? null,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        revisionId: entry.revisionId ?? null,
        revisionHash: entry.revisionHash ?? null,
        metadata: entry.metadata ?? null,
      });
    },

    async reserveAgentQuota({ entry, actions, since, amount, userMax, blogMax }) {
      if (actions.length === 0) throw new Error('reserveAgentQuota needs the counted actions');
      const id = crypto.randomUUID();
      const metadata = entry.metadata ? JSON.stringify(entry.metadata) : null;
      // The same rows agentUsage() counts: agent rows, not a background batch's, by quotaAmount.
      const used = (scope: SQL) => sql`(
          SELECT coalesce(sum(coalesce(json_extract(metadata, '$.quotaAmount'), 1)), 0)
          FROM audit_log
          WHERE ${scope}
            AND action IN (${sql.join(
              actions.map((a) => sql`${a}`),
              sql`, `,
            )})
            AND created_at >= ${since.getTime()}
            AND agent_client_id IS NOT NULL
            AND json_extract(metadata, '$.batch') IS NULL
        )`;
      const blogFits =
        blogMax === null
          ? sql`1`
          : sql`${used(sql`blog_id = ${entry.blogId}`)} + ${amount} <= ${blogMax}`;
      // One statement: SQLite (and D1, which runs each statement alone) cannot interleave
      // another reservation between the count and the insert.
      await db.run(sql`
        INSERT INTO audit_log
          (id, blog_id, actor_user_id, actor_uri, agent_client_id, grant_id, action, target_type,
           target_id, revision_id, revision_hash, metadata)
        SELECT ${id}, ${entry.blogId}, ${entry.actorUserId}, ${entry.actorUri ?? null},
               ${entry.agentClientId}, ${entry.grantId ?? null}, ${entry.action},
               ${entry.targetType ?? null}, ${entry.targetId ?? null}, ${entry.revisionId ?? null},
               ${entry.revisionHash ?? null}, ${metadata}
        WHERE ${used(sql`actor_user_id = ${entry.actorUserId}`)} + ${amount} <= ${userMax}
          AND ${blogFits}`);
      const row = first(
        await db.select({ id: auditLog.id }).from(auditLog).where(eq(auditLog.id, id)).limit(1),
      );
      return row?.id ?? null;
    },

    async completeAuditReservation(id, patch) {
      const set = Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined),
      ) as typeof patch;
      if (Object.keys(set).length === 0) return;
      await db.update(auditLog).set(set).where(eq(auditLog.id, id));
    },

    async releaseAuditQuota(id, action) {
      await db.update(auditLog).set({ action }).where(eq(auditLog.id, id));
    },

    async countAudit(query) {
      const rows = await db
        .select({ n: count() })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.blogId, query.blogId),
            typeof query.action === 'string'
              ? eq(auditLog.action, query.action)
              : inArray(auditLog.action, query.action),
            gte(auditLog.createdAt, query.since),
            query.agentOnly ? isNotNull(auditLog.agentClientId) : undefined,
          ),
        );
      return rows[0]?.n ?? 0;
    },

    async agentUsage(query) {
      if (query.actions.length === 0 || (!query.userId && !query.blogId)) return [];
      const rows = await db
        .select({
          action: auditLog.action,
          agentClientId: auditLog.agentClientId,
          amount: sql<number>`sum(coalesce(json_extract(${auditLog.metadata}, '$.quotaAmount'), 1))`,
          oldest: sql<number>`min(${auditLog.createdAt})`,
        })
        .from(auditLog)
        .where(
          and(
            query.userId ? eq(auditLog.actorUserId, query.userId) : undefined,
            query.blogId ? eq(auditLog.blogId, query.blogId) : undefined,
            inArray(auditLog.action, [...query.actions]),
            gte(auditLog.createdAt, query.since),
            isNotNull(auditLog.agentClientId),
            // work a background batch did for the agent is counted as the batch itself
            sql`json_extract(${auditLog.metadata}, '$.batch') IS NULL`,
          ),
        )
        .groupBy(auditLog.action, auditLog.agentClientId);
      return rows.map((r) => ({
        action: r.action,
        agentClientId: r.agentClientId ?? '',
        amount: Number(r.amount) || 0,
        oldest: new Date(Number(r.oldest)),
      }));
    },

    async insertSuggestions(input) {
      if (input.length === 0) return [];
      return db.insert(suggestions).values(input).returning(suggestionColumns);
    },

    async getSuggestion(id) {
      return first(
        await db.select(suggestionColumns).from(suggestions).where(eq(suggestions.id, id)).limit(1),
      );
    },

    async listSuggestions(postId, status) {
      const conditions: SQL[] = [eq(revisions.postId, postId)];
      if (status) conditions.push(eq(suggestions.status, status));
      return db
        .select(suggestionColumns)
        .from(suggestions)
        .innerJoin(revisions, eq(revisions.id, suggestions.revisionId))
        .where(and(...conditions))
        .orderBy(asc(suggestions.createdAt), asc(suggestions.rangeStart));
    },

    async resolveSuggestion(id, patch) {
      const rows = await db
        .update(suggestions)
        .set({
          status: patch.status,
          resolvedByUserId: patch.resolvedByUserId,
          resolvedAt: patch.resolvedAt,
          appliedRevisionId: patch.appliedRevisionId ?? null,
        })
        .where(and(eq(suggestions.id, id), eq(suggestions.status, 'open')))
        .returning(suggestionColumns);
      return first(rows);
    },

    async getAgentPolicy(blogId) {
      const row = first(
        await db.select().from(agentPolicies).where(eq(agentPolicies.blogId, blogId)).limit(1),
      );
      return row ? toAgentPolicy(row) : null;
    },

    async upsertAgentPolicy(blogId, patch) {
      const rows = await db
        .insert(agentPolicies)
        .values({ blogId, ...patch })
        .onConflictDoUpdate({
          target: agentPolicies.blogId,
          set: { ...patch, updatedAt: new Date() },
        })
        .returning();
      return toAgentPolicy(must(first(rows), 'agent policy'));
    },
  };
}
