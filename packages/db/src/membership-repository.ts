import { and, count, desc, eq, gt, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import {
  DomainError,
  type InstanceInviteRecord,
  type MembershipRepository,
  type OrgInvitationRecord,
  type UserDetail,
} from '@m-ai-blog/core';
import * as schema from './schema/index.ts';
import type { AnyDatabase } from './repository.ts';

const {
  actors,
  instanceInvites,
  instanceSettings,
  orgInvitations,
  orgMembers,
  orgs,
  sessions,
  users,
} = schema;

const userColumns = {
  id: users.id,
  name: users.name,
  email: users.email,
  role: users.role,
  status: users.status,
  inviteId: users.inviteId,
  emailVerified: users.emailVerified,
  createdAt: users.createdAt,
};

const first = <T>(rows: T[]): T | null => rows[0] ?? null;

const isUniqueViolation = (error: unknown): boolean => {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    if (/UNIQUE constraint failed|SQLITE_CONSTRAINT_(UNIQUE|PRIMARYKEY)/.test(e.message))
      return true;
  }
  return false;
};

/**
 * True for a row that is not an active admin, or when another active admin remains. Evaluated
 * inside the UPDATE or DELETE that changes the row, so two requests cannot both take away "the
 * other" admin: SQLite (D1) runs one statement at a time.
 */
const keepsAnAdmin = (id: string): SQL =>
  sql`(${users.role} <> 'admin' OR ${users.status} <> 'active' OR (SELECT count(*) FROM ${users} AS other WHERE other.role = 'admin' AND other.status = 'active' AND other.id <> ${id}) >= 1)`;

/** The same for org owners: the member is not an owner, or another owner remains. */
const keepsAnOwner = (orgActorId: string, userId: string): SQL =>
  sql`(${orgMembers.role} <> 'owner' OR (SELECT count(*) FROM ${orgMembers} AS other WHERE other.org_actor_id = ${orgActorId} AND other.role = 'owner' AND other.user_id <> ${userId}) >= 1)`;

export function createMembershipRepository(db: AnyDatabase): MembershipRepository {
  return {
    async claimBootstrap() {
      await db.insert(instanceSettings).values({ id: 1 }).onConflictDoNothing();
      const rows = await db
        .update(instanceSettings)
        .set({ bootstrapped: true })
        .where(
          and(
            eq(instanceSettings.id, 1),
            eq(instanceSettings.bootstrapped, false),
            // Defence in depth: never on an instance that already has accounts.
            sql`NOT EXISTS (SELECT 1 FROM ${users})`,
          ),
        )
        .returning({ id: instanceSettings.id });
      return rows.length === 1;
    },

    async isBootstrapped() {
      const rows = await db
        .select({ id: instanceSettings.id })
        .from(instanceSettings)
        .where(and(eq(instanceSettings.id, 1), eq(instanceSettings.bootstrapped, true)))
        .limit(1);
      if (rows.length > 0) return true;
      return (await db.select({ id: users.id }).from(users).limit(1)).length > 0;
    },

    async getUserDetail(id) {
      return first(await db.select(userColumns).from(users).where(eq(users.id, id)).limit(1));
    },

    async listUsers(query) {
      return db
        .select(userColumns)
        .from(users)
        .where(query.status ? eq(users.status, query.status) : undefined)
        .orderBy(desc(users.createdAt), users.id)
        .limit(query.limit)
        .offset(query.offset);
    },

    async countUsers(status) {
      const rows = await db
        .select({ n: count() })
        .from(users)
        .where(status ? eq(users.status, status) : undefined);
      return rows[0]?.n ?? 0;
    },

    async updateUser(id, patch) {
      if (Object.keys(patch).length === 0) return this.getUserDetail(id);
      const rows: UserDetail[] = await db
        .update(users)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(users.id, id))
        .returning(userColumns);
      return first(rows);
    },

    async updateUserKeepingAdmin(id, patch) {
      if (Object.keys(patch).length === 0) return this.getUserDetail(id);
      const takesAdminAway =
        (patch.role !== undefined && patch.role !== 'admin') ||
        (patch.status !== undefined && patch.status !== 'active');
      const rows: UserDetail[] = await db
        .update(users)
        .set({ ...patch, updatedAt: new Date() })
        .where(and(eq(users.id, id), takesAdminAway ? keepsAnAdmin(id) : undefined))
        .returning(userColumns);
      return first(rows);
    },

    async deleteUser(id) {
      await db.delete(users).where(eq(users.id, id));
    },

    async deleteUserKeepingAdmin(id) {
      const rows = await db
        .delete(users)
        .where(and(eq(users.id, id), keepsAnAdmin(id)))
        .returning({ id: users.id });
      return rows.length === 1;
    },

    async deleteSessionsOfUser(id) {
      await db.delete(sessions).where(eq(sessions.userId, id));
    },

    async countActiveAdmins() {
      const rows = await db
        .select({ n: count() })
        .from(users)
        .where(and(eq(users.role, 'admin'), eq(users.status, 'active')));
      return rows[0]?.n ?? 0;
    },

    async insertInstanceInvite(input) {
      const rows = await db.insert(instanceInvites).values(input).returning();
      const row = first(rows);
      if (!row) throw new DomainError('not_found', 'invite not found');
      return row satisfies InstanceInviteRecord;
    },

    async getInstanceInvite(id) {
      return first(
        await db.select().from(instanceInvites).where(eq(instanceInvites.id, id)).limit(1),
      );
    },

    async findInstanceInviteByTokenHash(tokenHash) {
      return first(
        await db
          .select()
          .from(instanceInvites)
          .where(eq(instanceInvites.tokenHash, tokenHash))
          .limit(1),
      );
    },

    async listInstanceInvites() {
      return db.select().from(instanceInvites).orderBy(desc(instanceInvites.createdAt));
    },

    async consumeInstanceInvite(id, input) {
      const rows = await db
        .update(instanceInvites)
        .set({ usedCount: sql`${instanceInvites.usedCount} + 1`, lastUsedAt: input.at })
        .where(
          and(
            eq(instanceInvites.id, id),
            isNull(instanceInvites.revokedAt),
            gt(instanceInvites.expiresAt, input.at),
            or(
              isNull(instanceInvites.maxUses),
              lt(instanceInvites.usedCount, instanceInvites.maxUses),
            ),
            or(
              isNull(instanceInvites.email),
              sql`lower(${instanceInvites.email}) = lower(${input.email})`,
            ),
          ),
        )
        .returning();
      return first(rows);
    },

    async revokeInstanceInvite(id, at) {
      const rows = await db
        .update(instanceInvites)
        .set({ revokedAt: at })
        .where(and(eq(instanceInvites.id, id), isNull(instanceInvites.revokedAt)))
        .returning();
      return first(rows);
    },

    async getOrg(actorId) {
      return first(
        await db
          .select({
            actorId: orgs.actorId,
            createdByUserId: orgs.createdByUserId,
            showPostAuthor: orgs.showPostAuthor,
            avatarAssetId: actors.avatarAssetId,
          })
          .from(orgs)
          .innerJoin(actors, eq(actors.id, orgs.actorId))
          .where(eq(orgs.actorId, actorId))
          .limit(1),
      );
    },

    async updateOrg(actorId, patch) {
      if (patch.showPostAuthor === undefined) return;
      await db
        .update(orgs)
        .set({ showPostAuthor: patch.showPostAuthor })
        .where(eq(orgs.actorId, actorId));
    },

    async updateActorProfile(actorId, patch) {
      if (Object.keys(patch).length === 0) return;
      try {
        await db
          .update(actors)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(actors.id, actorId));
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new DomainError('conflict', 'handle already exists', { reason: 'handle_taken' });
        }
        throw error;
      }
    },

    async updateOrgMemberRole(orgActorId, userId, role) {
      await db
        .update(orgMembers)
        .set({ role })
        .where(and(eq(orgMembers.orgActorId, orgActorId), eq(orgMembers.userId, userId)));
    },

    async updateOrgMemberRoleKeepingOwner(orgActorId, userId, role) {
      const rows = await db
        .update(orgMembers)
        .set({ role })
        .where(
          and(
            eq(orgMembers.orgActorId, orgActorId),
            eq(orgMembers.userId, userId),
            role === 'owner' ? undefined : keepsAnOwner(orgActorId, userId),
          ),
        )
        .returning({ userId: orgMembers.userId });
      return rows.length === 1;
    },

    async removeOrgMember(orgActorId, userId) {
      await db
        .delete(orgMembers)
        .where(and(eq(orgMembers.orgActorId, orgActorId), eq(orgMembers.userId, userId)));
    },

    async removeOrgMemberKeepingOwner(orgActorId, userId) {
      const rows = await db
        .delete(orgMembers)
        .where(
          and(
            eq(orgMembers.orgActorId, orgActorId),
            eq(orgMembers.userId, userId),
            keepsAnOwner(orgActorId, userId),
          ),
        )
        .returning({ userId: orgMembers.userId });
      return rows.length === 1;
    },

    async countOrgOwners(orgActorId) {
      const rows = await db
        .select({ n: count() })
        .from(orgMembers)
        .where(and(eq(orgMembers.orgActorId, orgActorId), eq(orgMembers.role, 'owner')));
      return rows[0]?.n ?? 0;
    },

    async insertOrgInvitation(input) {
      const rows = await db.insert(orgInvitations).values(input).returning();
      const row = first(rows);
      if (!row) throw new DomainError('not_found', 'invitation not found');
      return row satisfies OrgInvitationRecord;
    },

    async getOrgInvitation(id) {
      return first(
        await db.select().from(orgInvitations).where(eq(orgInvitations.id, id)).limit(1),
      );
    },

    async listOrgInvitations(orgActorId, status) {
      const conditions: SQL[] = [eq(orgInvitations.orgActorId, orgActorId)];
      if (status) conditions.push(eq(orgInvitations.status, status));
      return db
        .select()
        .from(orgInvitations)
        .where(and(...conditions))
        .orderBy(desc(orgInvitations.createdAt));
    },

    async listPendingInvitationsForUser(userId, at) {
      return db
        .select()
        .from(orgInvitations)
        .where(
          and(
            eq(orgInvitations.invitedUserId, userId),
            eq(orgInvitations.status, 'pending'),
            gt(orgInvitations.expiresAt, at),
          ),
        )
        .orderBy(desc(orgInvitations.createdAt));
    },

    async attachOrgInvitationsByInstanceInvite(instanceInviteId, userId) {
      return db
        .update(orgInvitations)
        .set({ invitedUserId: userId })
        .where(
          and(
            isNull(orgInvitations.invitedUserId),
            eq(orgInvitations.status, 'pending'),
            eq(orgInvitations.instanceInviteId, instanceInviteId),
          ),
        )
        .returning();
    },

    async resolveOrgInvitation(id, status, at) {
      const rows = await db
        .update(orgInvitations)
        .set({ status, respondedAt: at })
        .where(and(eq(orgInvitations.id, id), eq(orgInvitations.status, 'pending')))
        .returning();
      return first(rows);
    },
  };
}
