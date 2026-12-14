import { sql } from 'drizzle-orm';
import { check, index, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { createdAt, id, timestampMs } from './_columns.ts';
import { blogs } from './actors.ts';
import { users } from './auth.ts';

export const remoteActors = sqliteTable(
  'remote_actors',
  {
    id: id(),
    uri: text().notNull().unique(),
    handle: text(),
    host: text().notNull(),
    type: text(),
    displayName: text(),
    // human-readable profile page (the actor's `url`), when it has one
    url: text(),
    inboxUrl: text(),
    sharedInboxUrl: text(),
    publicKeyPem: text(),
    softwareName: text(),
    fetchedAt: timestampMs(),
    createdAt: createdAt(),
  },
  (t) => [index('remote_actors_host_idx').on(t.host)],
);

// Target is either a local blog or a remote actor.
export const follows = sqliteTable(
  'follows',
  {
    id: id(),
    followerUserId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    localBlogId: text().references(() => blogs.id, { onDelete: 'cascade' }),
    remoteActorId: text().references(() => remoteActors.id, { onDelete: 'cascade' }),
    status: text({ enum: ['pending', 'accepted'] })
      .notNull()
      .default('pending'),
    activityUri: text(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('follows_local_unique').on(t.followerUserId, t.localBlogId),
    uniqueIndex('follows_remote_unique').on(t.followerUserId, t.remoteActorId),
    check('follows_single_target', sql`(${t.localBlogId} IS NULL) <> (${t.remoteActorId} IS NULL)`),
  ],
);

// Timeline for the "my page".
export const inboxItems = sqliteTable(
  'inbox_items',
  {
    id: id(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Who delivered the object to this user: its author, or the actor that boosted it.
    remoteActorId: text().references(() => remoteActors.id, { onDelete: 'set null' }),
    // Actor URI of the verified author (attributedTo); Update / Delete are authorized against it.
    authorUri: text(),
    localBlogId: text().references(() => blogs.id, { onDelete: 'set null' }),
    activityType: text().notNull(),
    objectUri: text().notNull(),
    url: text(),
    title: text(),
    summary: text(),
    contentHtml: text(),
    publishedAt: timestampMs(),
    receivedAt: createdAt(),
    readAt: timestampMs(),
  },
  (t) => [
    uniqueIndex('inbox_items_user_object_unique').on(t.userId, t.objectUri),
    index('inbox_items_user_received_idx').on(t.userId, t.receivedAt),
    index('inbox_items_object_idx').on(t.objectUri),
  ],
);
