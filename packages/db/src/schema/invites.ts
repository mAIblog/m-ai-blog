import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { createdAt, id, timestampMs } from './_columns.ts';
import { orgs } from './actors.ts';
import { users } from './auth.ts';

// Instance sign-up invitations. Only the SHA-256 of the token is stored.
export const instanceInvites = sqliteTable(
  'instance_invites',
  {
    id: id(),
    tokenHash: text().notNull(),
    // when set, only this address may use the invite
    email: text(),
    role: text({ enum: ['admin', 'member'] })
      .notNull()
      .default('member'),
    // null: unlimited uses until expiry
    maxUses: integer(),
    usedCount: integer().notNull().default(0),
    expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
    revokedAt: timestampMs(),
    lastUsedAt: timestampMs(),
    source: text({ enum: ['admin', 'org'] })
      .notNull()
      .default('admin'),
    note: text(),
    createdByUserId: text().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('instance_invites_token_hash_unique').on(t.tokenHash)],
);

// Consent-based org membership invitations (existing users, or an email not registered yet).
export const orgInvitations = sqliteTable(
  'org_invitations',
  {
    id: id(),
    orgActorId: text()
      .notNull()
      .references(() => orgs.actorId, { onDelete: 'cascade' }),
    email: text(),
    invitedUserId: text().references(() => users.id, { onDelete: 'cascade' }),
    role: text({ enum: ['owner', 'admin', 'editor', 'author'] }).notNull(),
    status: text({ enum: ['pending', 'accepted', 'declined', 'revoked'] })
      .notNull()
      .default('pending'),
    invitedByUserId: text().references(() => users.id, { onDelete: 'set null' }),
    instanceInviteId: text().references(() => instanceInvites.id, { onDelete: 'set null' }),
    expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
    respondedAt: timestampMs(),
    createdAt: createdAt(),
  },
  (t) => [
    index('org_invitations_org_idx').on(t.orgActorId, t.status),
    index('org_invitations_user_idx').on(t.invitedUserId, t.status),
    index('org_invitations_email_idx').on(t.email, t.status),
  ],
);
