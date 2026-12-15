import { MAX_AGENT_DAILY_LIMIT, MAX_GRACE_MINUTES, REVISION_DISPLAY_LEVELS } from '@m-ai-blog/core';
import { z } from 'zod';

const id = z.string().min(1).max(64);
const level = z.enum(REVISION_DISPLAY_LEVELS);
const changeKind = z.enum(['major', 'minor']);
const frontmatter = z.record(z.string(), z.unknown());
const title = z.string().trim().min(1).max(200);
const bodyMd = z.string().max(500_000);
const changeNote = z.string().max(1000).nullable().optional();
const dailyLimit = z.number().int().min(0).max(MAX_AGENT_DAILY_LIMIT);

export const createBlogSchema = z.object({
  kind: z.enum(['user', 'org']).default('user'),
  handle: z.string().min(1).max(30),
  displayName: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  summary: z.string().max(2000).nullable().optional(),
});

export const listPostsQuery = z.object({
  blogId: id,
  status: z.enum(['published', 'drafts', 'all']).default('published'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const createPostSchema = z.object({
  blogId: id,
  slug: z.string().min(1).max(100).optional(),
  title,
  bodyMd,
  frontmatter: frontmatter.optional(),
});

export const updatePostSchema = z
  .object({
    baseRevisionId: id.optional(),
    slug: z.string().min(1).max(100).optional(),
    title: title.optional(),
    bodyMd: bodyMd.optional(),
    frontmatter: frontmatter.nullable().optional(),
  })
  .refine(
    (v) =>
      v.title !== undefined ||
      v.bodyMd !== undefined ||
      v.frontmatter !== undefined ||
      v.slug !== undefined,
    { message: 'nothing to update' },
  );

export const getPostQuery = z.object({
  version: z.enum(['head', 'published']).default('head'),
});

export const reviewSchema = z.object({
  revisionId: id,
  note: z.string().max(2000).nullable().optional(),
  changeNote,
  changeKind: changeKind.nullable().optional(),
});

export const approveSchema = z.object({
  revisionId: id,
  changeNote,
  changeKind: changeKind.nullable().optional(),
  publishAt: z.iso.datetime({ offset: true }).optional(),
});

export const revisionsQuery = z.object({
  scope: z.enum(['published', 'all']).default('published'),
});

export const diffQuery = z.object({
  from: z.coerce.number().int().min(1),
  to: z.coerce.number().int().min(1),
  mode: z.enum(['line', 'char']).default('line'),
});

export const listAssetsQuery = z.object({ blogId: id });

export const requestUploadSchema = z.object({
  blogId: id,
  filename: z.string().max(255).nullable().optional(),
  mime: z.string().min(1).max(100),
  size: z.number().int().positive(),
});

export const instanceRevisionDisplaySchema = z.object({
  default: level.optional(),
  cap: level.optional(),
  showEditor: z.boolean().optional(),
  showAiInvolvement: z.boolean().optional(),
});

export const blogRevisionDisplaySchema = z.object({
  level: level.nullable().optional(),
  showEditor: z.boolean().nullable().optional(),
  showAiInvolvement: z.boolean().nullable().optional(),
});

export const postRevisionDisplaySchema = z.object({
  level: level.nullable(),
});

export const instanceGeneralSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  publishGraceMinutes: z.number().int().min(0).max(MAX_GRACE_MINUTES).optional(),
  allowAgentExpedite: z.boolean().optional(),
  /** Per-user daily agent quotas (0 disables the operation for agents). */
  agentDailyLimits: z
    .object({
      drafts: dailyLimit.optional(),
      reviews: dailyLimit.optional(),
      publishes: dailyLimit.optional(),
      uploads: dailyLimit.optional(),
      imports: dailyLimit.optional(),
    })
    .optional(),
});

export const suggestionsQuery = z.object({
  status: z.enum(['open', 'accepted', 'rejected']).optional(),
});

export const createSuggestionsSchema = z.object({
  revisionId: id,
  suggestions: z
    .array(
      z.object({
        rangeStart: z.number().int().min(0),
        rangeEnd: z.number().int().min(0),
        replacement: z.string().max(100_000),
        comment: z.string().max(2000).nullable().optional(),
      }),
    )
    .min(1)
    .max(50),
});

export const agentPolicySchema = z.object({
  autoPublishEnabled: z.boolean().optional(),
  dailyLimit: z.number().int().min(0).max(100).optional(),
  allowedTopics: z.array(z.string().max(50)).max(50).nullable().optional(),
  graceMinutes: z.number().int().min(0).max(MAX_GRACE_MINUTES).optional(),
  agentSitePublish: z.enum(['immediate', 'after_grace']).optional(),
  allowAgentExpedite: z.boolean().optional(),
  // stricter daily agent quotas for the blog (null: the instance value)
  dailyDraftLimit: dailyLimit.nullable().optional(),
  dailyReviewLimit: dailyLimit.nullable().optional(),
  dailyUploadLimit: dailyLimit.nullable().optional(),
  dailyImportLimit: dailyLimit.nullable().optional(),
});

export const previewLinkSchema = z.object({
  revisionId: id.optional(),
  ttlSeconds: z
    .number()
    .int()
    .min(60)
    .max(7 * 24 * 60 * 60)
    .optional(),
});

export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const feedQuery = z.object({
  format: z.enum(['rss', 'atom']).default('rss'),
});

export const sitemapQuery = z.object({
  page: z.coerce.number().int().min(1).max(100_000).optional(),
});
