import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { createdAt, id, timestampMs } from './_columns.ts';
import { blogs } from './actors.ts';
import { users } from './auth.ts';

// Per-user inbox of small notices (invitations, approvals, reviews, publishes, follows).
export const notifications = sqliteTable(
  'notifications',
  {
    id: id(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text().notNull(),
    actorUserId: text().references(() => users.id, { onDelete: 'set null' }),
    blogId: text().references(() => blogs.id, { onDelete: 'cascade' }),
    subjectType: text(),
    subjectId: text(),
    data: text({ mode: 'json' }).$type<Record<string, unknown>>(),
    readAt: timestampMs(),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_user_created_idx').on(t.userId, t.createdAt)],
);
