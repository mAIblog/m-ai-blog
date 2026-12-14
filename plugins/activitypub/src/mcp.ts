import { DomainError, type AgentToolContext, type AnyAgentTool } from '@m-ai-blog/core';
import type { PluginContext } from '@m-ai-blog/plugin-sdk';
import { z } from 'zod';
import type { ApSettings } from './settings.ts';
import type { RemoteGrantView } from './syndication-service.ts';

// MCP tools for delegated editing (design §7.2): an agent of an org member edits a post on
// another server through the same signed path the web UI uses. Fedify loads on first use.

const id = z.string().min(1).max(64);

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: true } as const;

const grantJson = (grant: RemoteGrantView, blogId: string | null) => ({
  grant_id: grant.id,
  org_blog_id: blogId,
  title: grant.title,
  post_url: grant.postUrl,
  granted_by: grant.grantorUri,
  operations: grant.operations,
  state: grant.state,
  expires_at: new Date(grant.expiresAt).toISOString(),
});

interface RemotePost {
  post: { id: string; status: string; headRevisionId: string | null; url: string | null };
  revision: { id: string; number: number; title: string; bodyMd: string; frontmatter: unknown };
  grant: { operations: string[]; expiresAt: string };
  created?: boolean;
}

const remoteJson = (remote: RemotePost) => ({
  post: {
    id: remote.post.id,
    status: remote.post.status,
    head_revision_id: remote.post.headRevisionId,
    url: remote.post.url,
  },
  revision: {
    id: remote.revision.id,
    number: remote.revision.number,
    title: remote.revision.title,
    body_md: remote.revision.bodyMd,
    frontmatter: remote.revision.frontmatter,
  },
  operations: remote.grant.operations,
});

export function createRemoteTools(plugin: PluginContext<ApSettings>): AnyAgentTool[] {
  const syndication = async () =>
    (await (await import('./runtime.ts')).getApRuntime(plugin)).syndication;
  const repo = plugin.services.context.repo;

  /** The grant, after checking that the connection may act for the org it belongs to. */
  const grantFor = async (ctx: AgentToolContext, grantId: string) => {
    const grant = await (await syndication()).remoteGrant(ctx.principal, grantId);
    const blog = await repo.getBlogByActorId(grant.orgActorId);
    if (!blog) throw new DomainError('not_found', 'grant not found');
    ctx.assertBlog(blog.id);
    return grant;
  };

  const listInput = z.object({
    blog_id: id.optional().describe('Only grants of this org blog'),
  });
  const getInput = z.object({ grant_id: id });
  const updateInput = z.object({
    grant_id: id,
    base_revision_id: id.describe('head_revision_id from get_remote_post (optimistic lock)'),
    title: z.string().trim().min(1).max(200).optional(),
    body_md: z.string().max(500_000).optional(),
  });

  return [
    {
      name: 'list_remote_grants',
      title: 'List remote edit grants',
      description:
        'Posts on other servers that their authors let your organizations edit (delegated editing). Use grant_id with get_remote_post.',
      requiredScope: 'posts:read',
      annotations: { ...READ_ONLY, idempotentHint: true },
      inputSchema: listInput,
      returnsUntrustedContent: true,
      async handler(input: z.output<typeof listInput>, ctx) {
        if (input.blog_id) ctx.assertBlog(input.blog_id);
        const grants = await (await syndication()).remoteGrants(ctx.principal, input.blog_id);
        const blogs = new Map<string, string | null>();
        const visible = [];
        for (const grant of grants) {
          if (!blogs.has(grant.orgActorId)) {
            blogs.set(
              grant.orgActorId,
              (await repo.getBlogByActorId(grant.orgActorId))?.id ?? null,
            );
          }
          const blogId = blogs.get(grant.orgActorId) ?? null;
          if (blogId && ctx.grant.blogIds.includes(blogId)) visible.push(grantJson(grant, blogId));
        }
        return { grants: visible };
      },
    },
    {
      name: 'get_remote_post',
      title: 'Get remote post',
      description:
        'The current draft (head revision, body_md) of a post on another server, read under an edit grant. Use head_revision_id as base_revision_id for update_remote_draft.',
      requiredScope: 'posts:read',
      annotations: { ...READ_ONLY, idempotentHint: true },
      inputSchema: getInput,
      returnsUntrustedContent: true,
      async handler(input: z.output<typeof getInput>, ctx) {
        const grant = await grantFor(ctx, input.grant_id);
        const remote = await (
          await syndication()
        ).remoteCall<RemotePost>(ctx.principal, grant.id, { method: 'GET', path: '' });
        return remoteJson(remote);
      },
    },
    {
      name: 'update_remote_draft',
      title: 'Update remote draft',
      description:
        "Appends a revision to a post on another server (needs the 'edit' operation of the grant). The author's server records your user's actor as the editor; publishing still follows the author's approval flow. Fails with conflict/stale_base when base_revision_id is not the head: re-read with get_remote_post and merge.",
      requiredScope: 'drafts:write',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: updateInput,
      returnsUntrustedContent: true,
      async handler(input: z.output<typeof updateInput>, ctx) {
        const grant = await grantFor(ctx, input.grant_id);
        const remote = await (
          await syndication()
        ).remoteCall<RemotePost>(ctx.principal, grant.id, {
          method: 'PUT',
          path: '/draft',
          ifMatch: input.base_revision_id,
          body: {
            ...(input.title !== undefined && { title: input.title }),
            ...(input.body_md !== undefined && { bodyMd: input.body_md }),
          },
        });
        return { ...remoteJson(remote), created: remote.created ?? false };
      },
    },
  ];
}
