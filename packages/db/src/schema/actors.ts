import { sql } from 'drizzle-orm';
import { check, index, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { boolean } from './_boolean.ts';
import { createdAt, id, revisionDisplayLevel, updatedAt } from './_columns.ts';
import { users } from './auth.ts';

// Public identity (@handle@host) shared by users and orgs.
export const actors = sqliteTable(
  'actors',
  {
    id: id(),
    kind: text({ enum: ['user', 'org'] }).notNull(),
    handle: text().notNull(),
    displayName: text().notNull(),
    summary: text(),
    avatarAssetId: text(),
    userId: text().references(() => users.id, { onDelete: 'cascade' }),
    publicKeyPem: text(),
    privateKeyPem: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('actors_handle_unique').on(sql`lower(${t.handle})`),
    uniqueIndex('actors_user_id_unique').on(t.userId),
    check(
      'actors_kind_user_consistency',
      sql`(${t.kind} = 'user' AND ${t.userId} IS NOT NULL) OR (${t.kind} = 'org' AND ${t.userId} IS NULL)`,
    ),
  ],
);

export const orgs = sqliteTable('orgs', {
  actorId: text()
    .primaryKey()
    .references(() => actors.id, { onDelete: 'cascade' }),
  createdByUserId: text().references(() => users.id, { onDelete: 'set null' }),
  // show the writing member on org posts
  showPostAuthor: boolean().notNull().default(true),
  createdAt: createdAt(),
});

export const orgMembers = sqliteTable(
  'org_members',
  {
    orgActorId: text()
      .notNull()
      .references(() => orgs.actorId, { onDelete: 'cascade' }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text({ enum: ['owner', 'admin', 'editor', 'author'] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orgActorId, t.userId] }),
    index('org_members_user_id_idx').on(t.userId),
  ],
);

// One blog per actor for now; kept separate so every content table can carry blog_id.
export const blogs = sqliteTable('blogs', {
  id: id(),
  actorId: text()
    .notNull()
    .unique()
    .references(() => actors.id, { onDelete: 'cascade' }),
  title: text().notNull(),
  description: text(),
  // null = inherit from instance settings
  revisionDisplayLevel: revisionDisplayLevel(),
  revisionShowEditor: boolean(),
  revisionShowAiInvolvement: boolean(),
  // appearance overrides (null = site default); asset ids point at the blog's assets
  accentColor: text(),
  headerImageAssetId: text(),
  iconAssetId: text(),
  // optional icon shown in dark mode (only used while iconAssetId is set)
  iconDarkAssetId: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
