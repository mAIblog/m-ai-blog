import { and, desc, eq, isNull } from 'drizzle-orm';
import type { EditGrantRecord, EditGrantRepository } from '@m-ai-blog/core';
import * as schema from './schema/index.ts';
import type { AnyDatabase } from './repository.ts';

const { editGrants } = schema;

const toGrant = (row: typeof editGrants.$inferSelect): EditGrantRecord => ({
  ...row,
  allowedMembers: row.allowedMembers ?? null,
});

export function createEditGrantRepository(db: AnyDatabase): EditGrantRepository {
  return {
    async insertEditGrant(input) {
      const rows = await db.insert(editGrants).values(input).returning();
      return toGrant(rows[0] as typeof editGrants.$inferSelect);
    },

    async getEditGrant(id) {
      const rows = await db.select().from(editGrants).where(eq(editGrants.id, id)).limit(1);
      return rows[0] ? toGrant(rows[0]) : null;
    },

    async listEditGrantsByPost(postId) {
      const rows = await db
        .select()
        .from(editGrants)
        .where(eq(editGrants.postId, postId))
        .orderBy(desc(editGrants.createdAt), desc(editGrants.id));
      return rows.map(toGrant);
    },

    async revokeEditGrant(id, at) {
      const rows = await db
        .update(editGrants)
        .set({ revokedAt: at })
        .where(and(eq(editGrants.id, id), isNull(editGrants.revokedAt)))
        .returning();
      return rows[0] ? toGrant(rows[0]) : null;
    },
  };
}
