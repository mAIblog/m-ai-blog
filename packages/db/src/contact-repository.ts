import {
  DomainError,
  type ContactFormRecord,
  type ContactRepository,
  type ContactUser,
} from '@m-ai-blog/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { AnyDatabase } from './repository.ts';
import * as schema from './schema/index.ts';

const { blogContactForms, contactDailyCounts, instanceSettings, users } = schema;

const DEFAULT_FORM: ContactFormRecord = {
  enabled: false,
  recipientUserIds: [],
  webhookUrl: null,
  webhookFormat: 'generic',
  webhookSecret: null,
  webhookSetByUserId: null,
};

const contactUserColumns = { id: users.id, name: users.name, email: users.email };

const verifiedActive = and(eq(users.emailVerified, true), eq(users.status, 'active'));

export function createContactRepository(db: AnyDatabase): ContactRepository {
  const instanceForm = async (): Promise<ContactFormRecord> => {
    const rows = await db
      .select({
        enabled: instanceSettings.contactEnabled,
        recipientUserIds: instanceSettings.contactRecipientUserIds,
        webhookUrl: instanceSettings.contactWebhookUrl,
        webhookFormat: instanceSettings.contactWebhookFormat,
        webhookSecret: instanceSettings.contactWebhookSecret,
        webhookSetByUserId: instanceSettings.contactWebhookSetByUserId,
      })
      .from(instanceSettings)
      .where(eq(instanceSettings.id, 1))
      .limit(1);
    const row = rows[0];
    return row ? { ...row, recipientUserIds: row.recipientUserIds ?? [] } : DEFAULT_FORM;
  };

  const blogForm = async (blogId: string): Promise<ContactFormRecord> => {
    const rows = await db
      .select({
        enabled: blogContactForms.enabled,
        recipientUserIds: blogContactForms.recipientUserIds,
        webhookUrl: blogContactForms.webhookUrl,
        webhookFormat: blogContactForms.webhookFormat,
        webhookSecret: blogContactForms.webhookSecret,
        webhookSetByUserId: blogContactForms.webhookSetByUserId,
      })
      .from(blogContactForms)
      .where(eq(blogContactForms.blogId, blogId))
      .limit(1);
    const row = rows[0];
    return row ? { ...row, recipientUserIds: row.recipientUserIds ?? [] } : DEFAULT_FORM;
  };

  return {
    async getContactForm(form) {
      return form.kind === 'instance' ? instanceForm() : blogForm(form.blogId);
    },

    async saveContactForm(form, patch, updatedByUserId) {
      if (form.kind === 'instance') {
        const set: Partial<typeof instanceSettings.$inferInsert> = {};
        if (patch.enabled !== undefined) set.contactEnabled = patch.enabled;
        if (patch.recipientUserIds !== undefined)
          set.contactRecipientUserIds = patch.recipientUserIds;
        if (patch.webhookUrl !== undefined) set.contactWebhookUrl = patch.webhookUrl;
        if (patch.webhookFormat !== undefined) set.contactWebhookFormat = patch.webhookFormat;
        if (patch.webhookSecret !== undefined) set.contactWebhookSecret = patch.webhookSecret;
        if (patch.webhookSetByUserId !== undefined) {
          set.contactWebhookSetByUserId = patch.webhookSetByUserId;
        }
        await db.insert(instanceSettings).values({ id: 1 }).onConflictDoNothing();
        if (Object.keys(set).length > 0) {
          await db.update(instanceSettings).set(set).where(eq(instanceSettings.id, 1));
        }
        return instanceForm();
      }
      const values = { ...DEFAULT_FORM, ...patch };
      const set = { ...patch, updatedByUserId, updatedAt: new Date() };
      const rows = await db
        .insert(blogContactForms)
        .values({ blogId: form.blogId, ...values, updatedByUserId })
        .onConflictDoUpdate({ target: blogContactForms.blogId, set })
        .returning({ blogId: blogContactForms.blogId });
      if (!rows[0]) throw new DomainError('not_found', 'blog not found');
      return blogForm(form.blogId);
    },

    async hitContactDailyCount(formKey, day) {
      const sameDay = sql`${contactDailyCounts.day} = ${day}`;
      // SET reads the row as it was before the update, so both expressions see the old day.
      const rows = await db
        .insert(contactDailyCounts)
        .values({ formKey, day, count: 1 })
        .onConflictDoUpdate({
          target: contactDailyCounts.formKey,
          set: {
            count: sql`CASE WHEN ${sameDay} THEN ${contactDailyCounts.count} + 1 ELSE 1 END`,
            day,
          },
        })
        .returning({ count: contactDailyCounts.count });
      const hit = rows[0]?.count;
      if (hit === undefined) throw new Error('contact counter upsert returned no row');
      return hit;
    },

    async getContactDailyCount(formKey, day) {
      const rows = await db
        .select({ day: contactDailyCounts.day, count: contactDailyCounts.count })
        .from(contactDailyCounts)
        .where(eq(contactDailyCounts.formKey, formKey))
        .limit(1);
      return rows[0]?.day === day ? rows[0].count : 0;
    },

    async listAdminContactUsers(): Promise<ContactUser[]> {
      return db
        .select(contactUserColumns)
        .from(users)
        .where(and(eq(users.role, 'admin'), verifiedActive))
        .orderBy(users.name);
    },

    async getContactUsers(ids): Promise<ContactUser[]> {
      if (ids.length === 0) return [];
      return db
        .select(contactUserColumns)
        .from(users)
        .where(and(inArray(users.id, ids), verifiedActive))
        .orderBy(users.name);
    },
  };
}
