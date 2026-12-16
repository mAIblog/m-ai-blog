import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import { createdAt, id, revisionDisplayLevel, timestampMs, updatedAt } from './_columns.ts';
import { actors, blogs } from './actors.ts';
import { users } from './auth.ts';

export const posts = sqliteTable(
  'posts',
  {
    id: id(),
    blogId: text()
      .notNull()
      .references(() => blogs.id, { onDelete: 'cascade' }),
    ownerActorId: text()
      .notNull()
      .references(() => actors.id),
    // set for org-owned posts
    authorUserId: text().references(() => users.id, { onDelete: 'set null' }),
    slug: text().notNull(),
    status: text({ enum: ['draft', 'awaiting_approval', 'scheduled', 'published'] })
      .notNull()
      .default('draft'),
    headRevisionId: text().references((): AnySQLiteColumn => revisions.id),
    publishedRevisionId: text().references((): AnySQLiteColumn => revisions.id),
    scheduledAt: timestampMs(),
    publishedAt: timestampMs(),
    // delivery to other servers and RSS, after the grace period (design §4)
    federationState: text({ enum: ['pending', 'delivered', 'withheld'] }),
    federationDueAt: timestampMs(),
    revisionDisplayLevel: revisionDisplayLevel(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestampMs(),
  },
  (t) => [
    uniqueIndex('posts_blog_slug_unique').on(t.blogId, t.slug),
    index('posts_blog_status_idx').on(t.blogId, t.status),
  ],
);

// Append-only.
export const revisions = sqliteTable(
  'revisions',
  {
    id: id(),
    blogId: text()
      .notNull()
      .references(() => blogs.id, { onDelete: 'cascade' }),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    number: integer().notNull(),
    parentId: text().references((): AnySQLiteColumn => revisions.id),
    authorKind: text({ enum: ['human', 'agent'] }).notNull(),
    authorUserId: text().references(() => users.id, { onDelete: 'set null' }),
    // remote member who wrote it through a delegated edit (design §7.2); authorUserId is null then
    authorActorUri: text(),
    agentClientId: text(),
    title: text().notNull(),
    bodyMd: text().notNull(),
    frontmatterJson: text({ mode: 'json' }),
    contentHash: text().notNull(),
    html: text(),
    excerpt: text(),
    // Plain text of the rendered, sanitized HTML: what the public page shows. Site search indexes
    // this, never bodyMd (which may hold comments and markup the sanitizer drops). Set at publish.
    searchText: text(),
    changeNote: text(),
    changeKind: text({ enum: ['major', 'minor'] }),
    // set when this revision first became the published version
    publishedAt: timestampMs(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('revisions_post_number_unique').on(t.postId, t.number),
    index('revisions_blog_id_idx').on(t.blogId),
  ],
);

export const suggestions = sqliteTable(
  'suggestions',
  {
    id: id(),
    blogId: text()
      .notNull()
      .references(() => blogs.id, { onDelete: 'cascade' }),
    revisionId: text()
      .notNull()
      .references(() => revisions.id, { onDelete: 'cascade' }),
    rangeStart: integer().notNull(),
    rangeEnd: integer().notNull(),
    // text of the range when suggested; lets a suggestion follow a moved head
    originalText: text(),
    replacement: text().notNull(),
    comment: text(),
    status: text({ enum: ['open', 'accepted', 'rejected'] })
      .notNull()
      .default('open'),
    authorKind: text({ enum: ['human', 'agent'] }).notNull(),
    authorUserId: text().references(() => users.id, { onDelete: 'set null' }),
    agentClientId: text(),
    resolvedByUserId: text().references(() => users.id, { onDelete: 'set null' }),
    resolvedAt: timestampMs(),
    appliedRevisionId: text().references((): AnySQLiteColumn => revisions.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
  },
  (t) => [
    index('suggestions_revision_idx').on(t.revisionId, t.status),
    check('suggestions_range_valid', sql`${t.rangeStart} <= ${t.rangeEnd}`),
  ],
);

// Approval binds to a specific revision; a new head invalidates it.
export const approvals = sqliteTable(
  'approvals',
  {
    id: id(),
    blogId: text()
      .notNull()
      .references(() => blogs.id, { onDelete: 'cascade' }),
    revisionId: text()
      .notNull()
      .references(() => revisions.id, { onDelete: 'cascade' }),
    // null once the approving account is deleted (the approval itself stays in the history)
    approvedBy: text().references(() => users.id, { onDelete: 'set null' }),
    // set when an agent published under the blog's auto-publish policy
    agentClientId: text(),
    approvedAt: createdAt(),
    invalidatedAt: timestampMs(),
  },
  (t) => [index('approvals_revision_idx').on(t.revisionId)],
);

export const assets = sqliteTable(
  'assets',
  {
    id: id(),
    blogId: text()
      .notNull()
      .references(() => blogs.id, { onDelete: 'cascade' }),
    r2Key: text().notNull().unique(),
    filename: text(),
    mime: text().notNull(),
    size: integer().notNull(),
    status: text({ enum: ['pending', 'ready'] })
      .notNull()
      .default('pending'),
    uploadedByUserId: text().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('assets_blog_id_idx').on(t.blogId)],
);

// One-time upload tokens for the two-step (MCP) upload flow. Only the token hash is stored.
export const uploadTokens = sqliteTable(
  'upload_tokens',
  {
    tokenHash: text().primaryKey(),
    assetId: text()
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    blogId: text()
      .notNull()
      .references(() => blogs.id, { onDelete: 'cascade' }),
    mime: text().notNull(),
    size: integer().notNull(),
    expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
    usedAt: timestampMs(),
    createdByUserId: text().references(() => users.id, { onDelete: 'set null' }),
    agentClientId: text(),
    createdAt: createdAt(),
  },
  (t) => [index('upload_tokens_asset_idx').on(t.assetId)],
);
