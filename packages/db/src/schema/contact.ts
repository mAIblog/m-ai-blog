import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { boolean } from './_boolean.ts';
import { updatedAt } from './_columns.ts';
import { blogs } from './actors.ts';
import { users } from './auth.ts';

// Contact form of one blog (/@handle/contact); off by default. The instance operator's form lives
// in instance_settings. Messages themselves are never stored: they go through the job queue.
export const blogContactForms = sqliteTable('blog_contact_forms', {
  blogId: text()
    .primaryKey()
    .references(() => blogs.id, { onDelete: 'cascade' }),
  enabled: boolean().notNull().default(false),
  // owners / admins of the blog with a verified address, checked again at delivery
  recipientUserIds: text({ mode: 'json' }).$type<string[]>(),
  webhookUrl: text(),
  webhookFormat: text({ enum: ['generic', 'slack', 'discord'] })
    .notNull()
    .default('generic'),
  webhookSecret: text(),
  // who set the webhook URL: it is only used while that user still manages the blog
  webhookSetByUserId: text().references(() => users.id, { onDelete: 'set null' }),
  updatedByUserId: text().references(() => users.id, { onDelete: 'set null' }),
  updatedAt: updatedAt(),
});

// Accepted messages per form and UTC day ('instance' or a blog id), counted with one atomic
// upsert so parallel submissions cannot pass the daily limit. One row per form.
export const contactDailyCounts = sqliteTable('contact_daily_counts', {
  formKey: text().primaryKey(),
  day: text().notNull(),
  count: integer().notNull(),
});
