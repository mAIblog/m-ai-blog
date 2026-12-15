import { sql } from 'drizzle-orm';
import { index, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { createdAt, id, timestampMs } from './_columns.ts';
import { blogs } from './actors.ts';
import { users } from './auth.ts';
import { remoteActors } from './federation.ts';

// Moderation (design §7.6): blocks a user set against remote accounts / servers.
export const userBlocks = sqliteTable(
  'user_blocks',
  {
    id: id(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // domain: a host name (subdomains included); actor: a normalized actor URI
    kind: text({ enum: ['domain', 'actor'] }).notNull(),
    value: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('user_blocks_user_value_unique').on(t.userId, t.kind, t.value)],
);

// Servers the instance admin suspended: nothing is received from or sent to them.
export const domainBlocks = sqliteTable('domain_blocks', {
  id: id(),
  // normalized host name; subdomains are blocked too
  domain: text().notNull().unique(),
  severity: text({ enum: ['suspend'] })
    .notNull()
    .default('suspend'),
  // private note for the admins
  reason: text(),
  createdByUserId: text().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
});

// Reports of public posts and remote accounts / objects, handled by instance admins.
export const reports = sqliteTable(
  'reports',
  {
    id: id(),
    reporterUserId: text().references(() => users.id, { onDelete: 'set null' }),
    targetType: text({ enum: ['post', 'remote_actor', 'remote_object'] }).notNull(),
    // post id, actor URI or object URI: reports of the same thing share it
    targetKey: text().notNull(),
    postId: text(),
    blogId: text().references(() => blogs.id, { onDelete: 'set null' }),
    // the local user a post report is about (author, or owner of a user blog)
    targetUserId: text().references(() => users.id, { onDelete: 'set null' }),
    remoteActorId: text().references(() => remoteActors.id, { onDelete: 'set null' }),
    // host name of a remote target (for blocking the server)
    targetHost: text(),
    // what the reporter saw (title, url, handle...), kept when the target changes or goes away
    snapshot: text({ mode: 'json' }).$type<Record<string, unknown>>(),
    reason: text({
      enum: ['spam', 'abuse', 'illegal', 'sensitive', 'impersonation', 'other'],
    }).notNull(),
    comment: text(),
    status: text({ enum: ['open', 'resolved', 'dismissed'] })
      .notNull()
      .default('open'),
    // what the admin did: none / unpublish_post / suspend_user / block_domain
    resolutionAction: text(),
    resolutionNote: text(),
    resolvedByUserId: text().references(() => users.id, { onDelete: 'set null' }),
    resolvedAt: timestampMs(),
    createdAt: createdAt(),
  },
  (t) => [
    index('reports_status_created_idx').on(t.status, t.createdAt),
    index('reports_reporter_created_idx').on(t.reporterUserId, t.createdAt),
    index('reports_target_idx').on(t.targetType, t.targetKey),
    // one open report per reporter and target (repeated clicks do not pile up)
    uniqueIndex('reports_open_unique')
      .on(t.reporterUserId, t.targetType, t.targetKey)
      .where(sql`${t.status} = 'open'`),
  ],
);
