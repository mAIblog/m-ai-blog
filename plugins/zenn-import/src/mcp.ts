import { DomainError, type AnyAgentTool } from '@m-ai-blog/core';
import { z } from 'zod';
import type { JobView, ZennImportService } from './service.ts';

const source = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('github'),
    url: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .describe('https://github.com/<owner>/<repo> (zenn-cli layout)'),
    branch: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe('Branch; the default branch when omitted'),
    zenn_username: z
      .string()
      .trim()
      .max(64)
      .optional()
      .describe(
        'Zenn username of the author, to point canonical URLs at the originals on zenn.dev',
      ),
  }),
  z.object({
    type: z.literal('zenn_user'),
    username: z.string().trim().min(1).max(64).describe('Zenn username'),
    confirm_own_articles: z
      .literal(true)
      .describe(
        'Must be true: the signed-in user confirmed these are their own articles (recorded in the audit log)',
      ),
  }),
]);

const importInput = z.object({
  blog_id: z.string().min(1).max(64).describe('Blog to import into'),
  action: z
    .enum(['preview', 'status', 'run'])
    .describe(
      'preview: read a source and list its articles. status: progress of an import. run: create the selected articles as drafts / awaiting approval.',
    ),
  source: source.optional().describe('Required for preview'),
  job_id: z.string().min(1).max(64).optional().describe('Required for status and run'),
  items: z
    .array(
      z.object({
        index: z.number().int().min(0),
        slug: z
          .string()
          .trim()
          .max(100)
          .optional()
          .describe('Another slug when the Zenn slug is taken'),
      }),
    )
    .max(2000)
    .optional()
    .describe(
      'run: the articles to import (index from the preview). Skip conflicting ones or give another slug.',
    ),
  canonical: z
    .enum(['zenn', 'self'])
    .optional()
    .describe(
      'run: zenn keeps the Zenn original as canonical (default), self makes this blog canonical',
    ),
});

/** Compact view for agents (no bodies). */
const summary = (job: JobView) => ({
  job_id: job.id,
  status: job.status,
  source: job.source,
  progress: { total: job.total, fetched: job.fetched, processed: job.processed },
  counts: job.counts,
  warnings: job.warnings,
  articles: job.items.map((item) => ({
    index: item.index,
    kind: item.kind,
    title: item.title,
    slug: item.slug,
    published: item.published,
    published_at: item.publishedAt,
    topics: item.topics,
    images: item.imageCount,
    warnings: item.warnings.map((w) => w.message),
    status: item.status,
    ...(item.slugPlan && {
      slug_conflict: item.slugPlan.conflict,
      suggested_slug: item.slugPlan.suggestion,
    }),
    ...(item.postId && { post_id: item.postId, post_status: item.postStatus }),
    ...(item.error && { error: item.error }),
  })),
});

/**
 * import_zenn: previews a Zenn source and creates drafts / posts awaiting approval. Approval (and
 * delivery) stays with a person in the web UI.
 */
export function createImportTools(service: () => Promise<ZennImportService>): AnyAgentTool[] {
  return [
    {
      name: 'import_zenn',
      title: 'Import articles from Zenn',
      description:
        'Imports Zenn articles into a blog. 1) action "preview" with a source (a public GitHub repository in zenn-cli layout, or a Zenn username whose articles the user confirmed are their own) returns the articles, slug conflicts and conversion warnings. Zenn-username previews fetch bodies in the background: poll with action "status" until status is "preview". 2) action "run" with job_id and the selected items creates drafts; articles already published on Zenn are created awaiting approval. Images are copied to this server. Only a person in the web UI can approve; approved imports are not delivered to other servers unless they choose so. Needs drafts:write and assets:write.',
      requiredScope: 'drafts:write',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: importInput,
      returnsUntrustedContent: true,
      async handler(input: z.output<typeof importInput>, ctx) {
        // Images are uploaded too: the grant needs assets:write as well.
        if (!ctx.grant.scopes.includes('assets:write')) {
          throw new DomainError('forbidden', 'import_zenn also needs the assets:write scope', {
            reason: 'insufficient_scope',
            required: ['drafts:write', 'assets:write'],
          });
        }
        ctx.assertBlog(input.blog_id);
        const svc = await service();
        if (input.action === 'preview') {
          if (!input.source) throw new DomainError('validation', 'source is required for preview');
          const job = await svc.preview(
            ctx.principal,
            input.blog_id,
            input.source.type === 'github'
              ? {
                  kind: 'github',
                  url: input.source.url,
                  branch: input.source.branch ?? null,
                  zennUsername: input.source.zenn_username ?? null,
                }
              : {
                  kind: 'zenn',
                  username: input.source.username,
                  confirmOwnArticles: input.source.confirm_own_articles,
                },
          );
          return summary(job);
        }
        if (!input.job_id) throw new DomainError('validation', 'job_id is required');
        const current = await svc.view(ctx.principal, input.job_id);
        if (current.blogId !== input.blog_id)
          throw new DomainError('not_found', 'import not found');
        if (input.action === 'status') return summary(current);
        // Each imported article counts against the daily import quota (agents only).
        if ((input.items ?? []).length > 0) {
          await ctx.checkQuota('imports', input.blog_id, (input.items ?? []).length);
        }
        const job = await svc.run(ctx.principal, input.job_id, {
          items: (input.items ?? []).map((i) => ({ index: i.index, slug: i.slug ?? null })),
          ...(input.canonical && { canonical: input.canonical }),
        });
        return {
          ...summary(job),
          next_step:
            'The import runs in the background; poll with action "status". Posts already published on Zenn wait for approval by a person in the web UI (Zenn import page).',
        };
      },
    },
  ];
}
