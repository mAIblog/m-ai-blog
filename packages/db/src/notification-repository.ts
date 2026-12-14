import { and, count, desc, eq, inArray, isNull, lt, sql, type SQL } from 'drizzle-orm';
import type { NotificationRecord, NotificationRepository } from '@m-ai-blog/core';
import * as schema from './schema/index.ts';
import type { AnyDatabase } from './repository.ts';

const { notifications, users } = schema;

const toNotification = (row: typeof notifications.$inferSelect): NotificationRecord => ({
  ...row,
  data: row.data ?? null,
});

export function createNotificationRepository(db: AnyDatabase): NotificationRepository {
  return {
    async insertNotifications(input) {
      if (input.length === 0) return [];
      const rows = await db.insert(notifications).values(input).returning();
      return rows.map(toNotification);
    },

    async listNotifications(query) {
      const conditions: SQL[] = [eq(notifications.userId, query.userId)];
      if (query.unreadOnly) conditions.push(isNull(notifications.readAt));
      if (query.before) conditions.push(lt(notifications.createdAt, query.before));
      const rows = await db
        .select()
        .from(notifications)
        .where(and(...conditions))
        // rowid breaks ties of the same millisecond in insertion order (ids are random).
        .orderBy(desc(notifications.createdAt), desc(sql`${notifications}.rowid`))
        .limit(query.limit);
      return rows.map(toNotification);
    },

    async countUnreadNotifications(userId) {
      const rows = await db
        .select({ n: count() })
        .from(notifications)
        .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
      return rows[0]?.n ?? 0;
    },

    async markNotificationsRead(userId, ids, at) {
      if (ids && ids.length === 0) return 0;
      const conditions: SQL[] = [eq(notifications.userId, userId), isNull(notifications.readAt)];
      if (ids) conditions.push(inArray(notifications.id, ids));
      const rows = await db
        .update(notifications)
        .set({ readAt: at })
        .where(and(...conditions))
        .returning({ id: notifications.id });
      return rows.length;
    },

    async listUserIdsByRole(role) {
      const rows = await db.select({ id: users.id }).from(users).where(eq(users.role, role));
      return rows.map((r) => r.id);
    },
  };
}
