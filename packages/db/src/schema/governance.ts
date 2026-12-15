import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { boolean } from './_boolean.ts';
import { createdAt, id, timestampMs, updatedAt } from './_columns.ts';
import { blogs } from './actors.ts';
import { users } from './auth.ts';
import { posts, revisions } from './content.ts';

// Per-post, time-limited delegation to a remote org (design §7.2 option C).
export const editGrants = sqliteTable(
  'edit_grants',
  {
    id: id(),
    blogId: text()
      .notNull()
      .references(() => blogs.id, { onDelete: 'cascade' }),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    granteeActorUri: text().notNull(),
    operations: text({ mode: 'json' }).$type<Array<'suggest' | 'edit' | 'publish'>>().notNull(),
    allowedMembers: text({ mode: 'json' }).$type<string[]>(),
    expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
    revokedAt: timestampMs(),
    createdByUserId: text().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('edit_grants_post_idx').on(t.postId),
    index('edit_grants_grantee_idx').on(t.granteeActorUri),
  ],
);

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: id(),
    blogId: text().references(() => blogs.id, { onDelete: 'set null' }),
    actorUserId: text().references(() => users.id, { onDelete: 'set null' }),
    actorUri: text(),
    agentClientId: text(),
    grantId: text().references(() => editGrants.id, { onDelete: 'set null' }),
    action: text().notNull(),
    targetType: text(),
    targetId: text(),
    revisionId: text().references(() => revisions.id, { onDelete: 'set null' }),
    revisionHash: text(),
    metadata: text({ mode: 'json' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_log_blog_created_idx').on(t.blogId, t.createdAt),
    // per-user daily agent quotas (design §5.1)
    index('audit_log_actor_created_idx').on(t.actorUserId, t.createdAt),
  ],
);

export const agentPolicies = sqliteTable('agent_policies', {
  blogId: text()
    .primaryKey()
    .references(() => blogs.id, { onDelete: 'cascade' }),
  autoPublishEnabled: boolean().notNull().default(false),
  dailyLimit: integer().notNull().default(3),
  allowedTopics: text({ mode: 'json' }).$type<string[]>(),
  allowedClientIds: text({ mode: 'json' }).$type<string[]>(),
  graceMinutes: integer().notNull().default(10),
  agentSitePublish: text({ enum: ['immediate', 'after_grace'] })
    .notNull()
    .default('after_grace'),
  allowAgentExpedite: boolean().notNull().default(false),
  // stricter daily agent quotas for this blog; null: the instance value (which also caps them)
  dailyDraftLimit: integer(),
  dailyReviewLimit: integer(),
  dailyUploadLimit: integer(),
  dailyImportLimit: integer(),
  updatedByUserId: text().references(() => users.id, { onDelete: 'set null' }),
  updatedAt: updatedAt(),
});

// Failed-or-pending re-authentication attempts before deleting the account (design §7.4.1).
// One row per user, counted with one atomic upsert so parallel requests cannot pass the limit.
export const reauthAttempts = sqliteTable('reauth_attempts', {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  count: integer().notNull(),
  windowStartedAt: integer({ mode: 'timestamp_ms' }).notNull(),
});
