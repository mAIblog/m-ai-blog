import { sql } from 'drizzle-orm';
import { check, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { boolean } from './_boolean.ts';
import { revisionDisplayLevel, timestampMs, updatedAt } from './_columns.ts';

// Single-row table (id = 1).
export const instanceSettings = sqliteTable(
  'instance_settings',
  {
    id: integer().primaryKey().default(1),
    name: text().notNull().default('m-ai-blog'),
    registrationMode: text({ enum: ['invite', 'approval', 'open'] })
      .notNull()
      .default('invite'),
    revisionDisplayDefault: revisionDisplayLevel().notNull().default('off'),
    revisionDisplayCap: revisionDisplayLevel().notNull().default('diff'),
    revisionShowEditor: boolean().notNull().default(true),
    revisionShowAiInvolvement: boolean().notNull().default(true),
    // grace period between the site publish and delivery to other servers / RSS (design §4)
    publishGraceMinutes: integer().notNull().default(10),
    // whether blogs may let agents expedite delivery (MCP deliver_now)
    allowAgentExpedite: boolean().notNull().default(false),
    // daily agent (MCP) quotas per user, rolling 24 hours; 0 disables (design §5.1)
    agentDailyDrafts: integer().notNull().default(20),
    agentDailyReviews: integer().notNull().default(30),
    agentDailyPublishes: integer().notNull().default(5),
    agentDailyUploads: integer().notNull().default(100),
    agentDailyImports: integer().notNull().default(50),
    // site appearance (design §6.1); asset ids point at site_assets
    tagline: text(),
    logoAssetId: text(),
    // optional logo shown in dark mode (falls back to logoAssetId)
    logoDarkAssetId: text(),
    faviconAssetId: text(),
    ogpAssetId: text(),
    activeThemeId: text().notNull().default('default'),
    allowBlogAppearanceOverride: boolean().notNull().default(true),
    // terms of service and privacy policy (Markdown); null hides /terms and /privacy
    termsMarkdown: text(),
    termsUpdatedAt: timestampMs(),
    privacyMarkdown: text(),
    privacyUpdatedAt: timestampMs(),
    // contact form for the instance operator (/contact); off by default. Recipients are user ids
    // (verified admins, checked again at delivery); the webhook secret signs generic payloads.
    contactEnabled: boolean().notNull().default(false),
    contactRecipientUserIds: text({ mode: 'json' }).$type<string[]>(),
    contactWebhookUrl: text(),
    contactWebhookFormat: text({ enum: ['generic', 'slack', 'discord'] })
      .notNull()
      .default('generic'),
    contactWebhookSecret: text(),
    // who set the webhook URL: it is only used while that user is still an active admin
    contactWebhookSetByUserId: text(),
    // flipped atomically by the first sign-up, which becomes the admin
    bootstrapped: boolean().notNull().default(false),
    updatedAt: updatedAt(),
  },
  (t) => [check('instance_settings_singleton', sql`${t.id} = 1`)],
);
