import { DomainError, type AnyAgentTool } from '@m-ai-blog/core';
import { z } from 'zod';
import type { I18nService } from './service.ts';

const translateInput = z.object({
  post_id: z.string().min(1).max(64).describe('The post to translate (any version of its group)'),
  locale: z
    .string()
    .trim()
    .min(2)
    .max(35)
    .describe('Target language as a BCP 47 tag, e.g. "en", "zh-Hant"'),
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe('Translated title; defaults to the source title until you update the draft'),
});

/** translate_post: the entry point; the agent translates and writes with update_draft. */
export function createTranslationTools(service: () => Promise<I18nService>): AnyAgentTool[] {
  return [
    {
      name: 'translate_post',
      title: 'Start a translation',
      description:
        "Creates (or returns the existing) draft translation of a post in another language. The draft starts as a copy of the source post's current text: translate source.body_md yourself, then call update_draft with translation.post_id and base_revision_id = translation.head_revision_id. The translation is an ordinary post: it goes through the same review and approval flow. Creating one counts against the daily quota of new drafts.",
      requiredScope: 'drafts:write',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: translateInput,
      returnsUntrustedContent: true,
      async handler(input: z.output<typeof translateInput>, ctx) {
        const post = await ctx.services.context.repo.getPost(input.post_id);
        if (!post || post.deletedAt) throw new DomainError('not_found', 'post not found');
        ctx.assertBlog(post.blogId);
        const result = await (
          await service()
        ).createTranslation(ctx.principal, post.id, {
          locale: input.locale,
          ...(input.title !== undefined && { title: input.title }),
        });
        return {
          created: result.created,
          translation: {
            post_id: result.post.id,
            slug: result.post.slug,
            locale: result.locale,
            status: result.post.status,
            head_revision_id: result.revision.id,
            title: result.revision.title,
          },
          source: {
            post_id: result.source.post.id,
            locale: result.source.locale,
            revision_id: result.source.revision.id,
            title: result.source.revision.title,
            body_md: result.source.revision.bodyMd,
          },
          next_step: `Translate the title and body_md from ${result.source.locale} into ${result.locale} (keep Markdown structure, code blocks, URLs and image paths as they are), then call update_draft with post_id "${result.post.id}" and base_revision_id "${result.revision.id}".`,
        };
      },
    },
  ];
}
