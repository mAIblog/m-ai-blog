import {
  DomainError,
  mediaPath,
  type AgentToolDefinition,
  type AssetRecord,
  type PostRecord,
  type RevisionRecord,
  type SuggestionRecord,
} from '@m-ai-blog/core';
import { z } from 'zod';

// Built-in MCP tools (design §5). Each one resolves the blog it touches and checks it against
// the blogs granted on the consent screen before calling the core services.

export const MAX_INLINE_UPLOAD_BYTES = 2 * 1024 * 1024;

const id = z.string().min(1).max(64);
const changeKind = z.enum(['major', 'minor']);
const frontmatter = z
  .record(z.string(), z.unknown())
  .describe('Frontmatter object, e.g. { "emoji": "📝", "topics": ["cloudflare"] }');

const postJson = (post: PostRecord) => ({
  id: post.id,
  blog_id: post.blogId,
  slug: post.slug,
  status: post.status,
  head_revision_id: post.headRevisionId,
  published_revision_id: post.publishedRevisionId,
  scheduled_at: post.scheduledAt,
  published_at: post.publishedAt,
  federation_state: post.federationState,
  federation_due_at: post.federationDueAt,
  updated_at: post.updatedAt,
});

const revisionJson = (revision: RevisionRecord, withBody = true) => ({
  id: revision.id,
  number: revision.number,
  author_kind: revision.authorKind,
  agent_client_id: revision.agentClientId,
  title: revision.title,
  ...(withBody && { body_md: revision.bodyMd, frontmatter: revision.frontmatterJson }),
  change_note: revision.changeNote,
  change_kind: revision.changeKind,
  created_at: revision.createdAt,
});

const suggestionJson = (s: SuggestionRecord) => ({
  id: s.id,
  revision_id: s.revisionId,
  range_start: s.rangeStart,
  range_end: s.rangeEnd,
  original_text: s.originalText,
  replacement: s.replacement,
  comment: s.comment,
  status: s.status,
});

const assetJson = (asset: AssetRecord, origin: string) => {
  const url = new URL(mediaPath(asset), origin).toString();
  return {
    asset_id: asset.id,
    status: asset.status,
    mime: asset.mime,
    size: asset.size,
    url,
    markdown: `![${(asset.filename ?? '').replace(/[[\]]/g, '')}](${mediaPath(asset)})`,
  };
};

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

const listBlogs: AgentToolDefinition<Record<string, never>> = {
  name: 'list_blogs',
  title: 'List blogs',
  description: 'Blogs this connection may access (chosen by the user on the consent screen).',
  requiredScope: 'posts:read',
  annotations: { ...READ_ONLY, idempotentHint: true },
  inputSchema: z.object({}),
  returnsUntrustedContent: true,
  async handler(_input, ctx) {
    const mine = await ctx.services.blogs.listMyBlogs(ctx.principal);
    return {
      blogs: mine
        .filter((b) => ctx.grant.blogIds.includes(b.blog.id))
        .map((b) => ({
          id: b.blog.id,
          title: b.blog.title,
          description: b.blog.description,
          handle: b.actor.handle,
          kind: b.actor.kind,
          role: b.role,
          url: new URL(`/@${b.actor.handle}`, ctx.origin).toString(),
        })),
    };
  },
};

const listPostsInput = z.object({
  blog_id: id,
  status: z
    .enum(['published', 'drafts', 'all'])
    .default('all')
    .describe('published: has a public version; drafts: unpublished changes'),
  limit: z.number().int().min(1).max(100).default(20),
  offset: z.number().int().min(0).default(0),
});

const listPosts: AgentToolDefinition<z.output<typeof listPostsInput>> = {
  name: 'list_posts',
  title: 'List posts',
  description: 'Posts of a blog, newest first, with the title of the head (or published) version.',
  requiredScope: 'posts:read',
  annotations: { ...READ_ONLY, idempotentHint: true },
  inputSchema: listPostsInput,
  returnsUntrustedContent: true,
  async handler(input, ctx) {
    ctx.assertBlog(input.blog_id);
    const posts = await ctx.services.posts.listPosts(ctx.principal, input.blog_id, {
      visibility: input.status,
      limit: input.limit,
      offset: input.offset,
    });
    return {
      posts: posts.map((p) => ({ ...postJson(p.post), title: p.title, excerpt: p.excerpt })),
    };
  },
};

const getPostInput = z.object({
  post_id: id,
  version: z.enum(['head', 'published']).default('head'),
});

const getPost: AgentToolDefinition<z.output<typeof getPostInput>> = {
  name: 'get_post',
  title: 'Get post',
  description:
    'A post with its head (latest draft) or published revision, including body_md. Use head_revision_id as base_revision_id for update_draft.',
  requiredScope: 'posts:read',
  annotations: { ...READ_ONLY, idempotentHint: true },
  inputSchema: getPostInput,
  returnsUntrustedContent: true,
  async handler(input, ctx) {
    const { post, revision } = await ctx.services.posts.getPost(
      ctx.principal,
      input.post_id,
      input.version,
    );
    ctx.assertBlog(post.blogId);
    const open = await ctx.services.suggestions.list(ctx.principal, post.id, 'open');
    return {
      post: postJson(post),
      revision: revisionJson(revision),
      open_suggestions: open.length,
    };
  },
};

const createDraftInput = z.object({
  blog_id: id,
  title: z.string().trim().min(1).max(200),
  body_md: z.string().max(500_000).describe('Zenn-compatible Markdown'),
  frontmatter: frontmatter.optional(),
  slug: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,98}[a-z0-9]$|^[a-z0-9]$/)
    .optional()
    .describe('Defaults to a random slug; cannot change after publishing'),
});

const createDraft: AgentToolDefinition<z.output<typeof createDraftInput>> = {
  name: 'create_draft',
  title: 'Create draft',
  description:
    'Creates a new unpublished post (revision 1). Nothing becomes public. Counts against the daily quota of new drafts.',
  requiredScope: 'drafts:write',
  annotations: { ...WRITE, idempotentHint: false },
  inputSchema: createDraftInput,
  async handler(input, ctx) {
    ctx.assertBlog(input.blog_id);
    await ctx.checkQuota('drafts', input.blog_id);
    const { post, revision } = await ctx.services.posts.createDraft(ctx.principal, {
      blogId: input.blog_id,
      title: input.title,
      bodyMd: input.body_md,
      ...(input.frontmatter !== undefined && { frontmatter: input.frontmatter }),
      ...(input.slug !== undefined && { slug: input.slug }),
    });
    return { post: postJson(post), revision: revisionJson(revision, false) };
  },
};

const updateDraftInput = z.object({
  post_id: id,
  base_revision_id: id.describe('The head_revision_id you edited (optimistic lock)'),
  title: z.string().trim().min(1).max(200).optional(),
  body_md: z.string().max(500_000).optional(),
  frontmatter: frontmatter.nullable().optional(),
});

const updateDraft: AgentToolDefinition<z.output<typeof updateDraftInput>> = {
  name: 'update_draft',
  title: 'Update draft',
  description:
    'Appends a new revision. Fails with conflict/stale_base when base_revision_id is not the current head: re-read with get_post and merge. Editing a post under review returns it to draft.',
  requiredScope: 'drafts:write',
  annotations: { ...WRITE, idempotentHint: false },
  inputSchema: updateDraftInput,
  async handler(input, ctx) {
    const { post: current } = await ctx.services.posts.getPost(ctx.principal, input.post_id);
    ctx.assertBlog(current.blogId);
    if (
      input.title === undefined &&
      input.body_md === undefined &&
      input.frontmatter === undefined
    ) {
      throw new DomainError('validation', 'nothing to update');
    }
    const result = await ctx.services.posts.updateDraft(ctx.principal, input.post_id, {
      baseRevisionId: input.base_revision_id,
      ...(input.title !== undefined && { title: input.title }),
      ...(input.body_md !== undefined && { bodyMd: input.body_md }),
      ...(input.frontmatter !== undefined && { frontmatter: input.frontmatter }),
    });
    return {
      created: result.created,
      post: postJson(result.post),
      revision: revisionJson(result.revision, false),
    };
  },
};

const suggestionItem = z.union([
  z.object({
    range_start: z.number().int().min(0).describe('UTF-16 offset in body_md'),
    range_end: z.number().int().min(0),
    replacement: z.string().max(100_000),
    comment: z.string().max(2000).optional(),
  }),
  z.object({
    original_text: z
      .string()
      .min(1)
      .describe('Exact text to replace (must be unique, or set occurrence)'),
    occurrence: z.number().int().min(1).optional(),
    replacement: z.string().max(100_000),
    comment: z.string().max(2000).optional(),
  }),
]);

const suggestEditsInput = z.object({
  revision_id: id,
  suggestions: z.array(suggestionItem).min(1).max(50),
});

const suggestEdits: AgentToolDefinition<z.output<typeof suggestEditsInput>> = {
  name: 'suggest_edits',
  title: 'Suggest edits',
  description:
    'Proposes replacements for parts of a revision body without changing it. A human accepts or rejects each one in the editor; accepting creates a new revision.',
  requiredScope: 'drafts:write',
  annotations: { ...WRITE, idempotentHint: false },
  inputSchema: suggestEditsInput,
  async handler(input, ctx) {
    const blogId = await blogOfRevision(ctx, input.revision_id);
    ctx.assertBlog(blogId);
    const created = await ctx.services.suggestions.create(
      ctx.principal,
      input.revision_id,
      input.suggestions.map((s) =>
        'original_text' in s
          ? {
              originalText: s.original_text,
              ...(s.occurrence !== undefined && { occurrence: s.occurrence }),
              replacement: s.replacement,
              comment: s.comment ?? null,
            }
          : {
              rangeStart: s.range_start,
              rangeEnd: s.range_end,
              replacement: s.replacement,
              comment: s.comment ?? null,
            },
      ),
    );
    return { suggestions: created.map(suggestionJson) };
  },
};

const renderPreviewInput = z.object({ revision_id: id });

const renderPreview: AgentToolDefinition<z.output<typeof renderPreviewInput>> = {
  name: 'render_preview',
  title: 'Render preview',
  description:
    'A temporary signed URL where a human can view the revision without signing in, plus warnings (broken media/internal links, unsupported embeds, Markdown problems).',
  requiredScope: 'posts:read',
  annotations: { ...READ_ONLY, idempotentHint: false },
  inputSchema: renderPreviewInput,
  async handler(input, ctx) {
    const revision = await ctx.services.context.repo.getRevision(input.revision_id);
    if (!revision) throw new DomainError('not_found', 'revision not found');
    ctx.assertBlog(revision.blogId);
    const warnings = await ctx.services.previews.warnings(ctx.principal, revision.id);
    const link = ctx.services.previews.enabled
      ? await ctx.services.previews.createLink(ctx.principal, revision.postId, {
          revisionId: revision.id,
        })
      : null;
    return {
      preview_url: link ? new URL(link.path, ctx.origin).toString() : null,
      expires_at: link?.expiresAt ?? null,
      warnings,
    };
  },
};

const requestUploadInput = z.object({
  blog_id: id,
  filename: z.string().max(255),
  mime: z.string().min(1).max(100),
  size: z.number().int().positive().describe('Exact byte size of the file'),
});

const requestUploadUrl: AgentToolDefinition<z.output<typeof requestUploadInput>> = {
  name: 'request_upload_url',
  title: 'Request upload URL',
  description:
    'Step 1 of an image upload: returns a one-time URL. PUT the raw bytes there with the given Content-Type, then call finalize_asset.',
  requiredScope: 'assets:write',
  annotations: { ...WRITE, idempotentHint: false },
  inputSchema: requestUploadInput,
  async handler(input, ctx) {
    ctx.assertBlog(input.blog_id);
    await ctx.checkQuota('uploads', input.blog_id);
    const ticket = await ctx.services.assets.requestUpload(ctx.principal, {
      blogId: input.blog_id,
      filename: input.filename,
      mime: input.mime,
      size: input.size,
    });
    return {
      asset_id: ticket.assetId,
      upload_url: new URL(ticket.uploadPath, ctx.origin).toString(),
      method: 'PUT',
      headers: { 'Content-Type': input.mime },
      expires_at: ticket.expiresAt,
      max_bytes: ticket.maxBytes,
    };
  },
};

const finalizeInput = z.object({ asset_id: id });

const finalizeAsset: AgentToolDefinition<z.output<typeof finalizeInput>> = {
  name: 'finalize_asset',
  title: 'Finalize asset',
  description: 'Step 3 of an upload: checks the uploaded bytes and returns the Markdown to embed.',
  requiredScope: 'assets:write',
  annotations: { ...WRITE, idempotentHint: true },
  inputSchema: finalizeInput,
  async handler(input, ctx) {
    const pending = await ctx.services.context.repo.getAsset(input.asset_id);
    if (!pending) throw new DomainError('not_found', 'asset not found');
    ctx.assertBlog(pending.blogId);
    const asset = await ctx.services.assets.finalize(ctx.principal, input.asset_id);
    return assetJson(asset, ctx.origin);
  },
};

const inlineInput = z.object({
  blog_id: id,
  filename: z.string().max(255),
  mime: z.string().min(1).max(100),
  data_base64: z
    .string()
    .min(1)
    .max(Math.ceil((MAX_INLINE_UPLOAD_BYTES * 4) / 3) + 4),
});

const uploadAssetInline: AgentToolDefinition<z.output<typeof inlineInput>> = {
  name: 'upload_asset_inline',
  title: 'Upload small image',
  description: `Uploads a small image sent as base64 (at most ${MAX_INLINE_UPLOAD_BYTES / 1024 / 1024} MB). Prefer request_upload_url for anything larger.`,
  requiredScope: 'assets:write',
  annotations: { ...WRITE, idempotentHint: false },
  inputSchema: inlineInput,
  async handler(input, ctx) {
    ctx.assertBlog(input.blog_id);
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = Uint8Array.from(atob(input.data_base64.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
    } catch {
      throw new DomainError('validation', 'data_base64 is not valid base64');
    }
    if (bytes.byteLength > MAX_INLINE_UPLOAD_BYTES) {
      throw new DomainError('payload_too_large', 'use request_upload_url for files over 2 MB');
    }
    await ctx.checkQuota('uploads', input.blog_id);
    const asset = await ctx.services.assets.uploadDirect(ctx.principal, {
      blogId: input.blog_id,
      filename: input.filename,
      mime: input.mime,
      body: bytes.buffer,
    });
    return assetJson(asset, ctx.origin);
  },
};

const requestReviewInput = z.object({
  revision_id: id.describe('Must be the head revision of the post'),
  note: z.string().max(2000).optional().describe('Message to the human reviewer'),
  change_note: z
    .string()
    .max(1000)
    .optional()
    .describe('Public change note for the revision history'),
  change_kind: changeKind.optional(),
});

const requestReview: AgentToolDefinition<z.output<typeof requestReviewInput>> = {
  name: 'request_review',
  title: 'Request review',
  description:
    'Asks a human to review and approve the revision. Approval itself is only possible in the web UI.',
  requiredScope: 'review:request',
  annotations: { ...WRITE, idempotentHint: false },
  inputSchema: requestReviewInput,
  async handler(input, ctx) {
    const revision = await revisionOrThrow(ctx, input.revision_id);
    ctx.assertBlog(revision.blogId);
    await ctx.checkQuota('reviews', revision.blogId);
    const post = await ctx.services.posts.requestReview(ctx.principal, revision.postId, {
      revisionId: revision.id,
      note: input.note ?? null,
      ...(input.change_note !== undefined && { changeNote: input.change_note }),
      ...(input.change_kind !== undefined && { changeKind: input.change_kind }),
    });
    return { post: postJson(post) };
  },
};

const publishInput = z.object({
  revision_id: id.describe('Must be the head revision of the post'),
  change_note: z.string().max(1000).optional(),
  change_kind: changeKind.optional(),
});

const publish: AgentToolDefinition<z.output<typeof publishInput>> = {
  name: 'publish',
  title: 'Publish',
  description:
    "Publishes the revision without human approval. Delivery to other servers (ActivityPub) and RSS always waits for the grace period, during which a human can still withhold or cancel it; the site publish waits too unless the blog shows agent posts on the site right away. Allowed only when the token has posts:publish AND the blog's agent auto-publish policy permits it (daily limit, allowed topics).",
  requiredScope: 'posts:publish',
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: publishInput,
  async handler(input, ctx) {
    const revision = await revisionOrThrow(ctx, input.revision_id);
    ctx.assertBlog(revision.blogId);
    await ctx.checkQuota('publishes', revision.blogId);
    const result = await ctx.services.posts.agentPublish(ctx.principal, revision.postId, {
      revisionId: revision.id,
      ...(input.change_note !== undefined && { changeNote: input.change_note }),
      ...(input.change_kind !== undefined && { changeKind: input.change_kind }),
    });
    return {
      post: postJson(result.post),
      scheduled_at: result.post.scheduledAt,
      federation_due_at: result.post.federationDueAt,
    };
  },
};

const deliverNowInput = z.object({
  post_id: id,
  confirm_token: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('The confirm_token from the first call; omit it on the first call'),
});

const deliverNow: AgentToolDefinition<z.output<typeof deliverNowInput>> = {
  name: 'deliver_now',
  title: 'Deliver now',
  description:
    'Expedites the pending delivery of a post that is already published on the site: other servers (ActivityPub) and RSS get it now instead of after the grace period. Two steps: call without confirm_token to see what would be delivered and get a token, then call again with confirm_token between 30 seconds and 10 minutes later. Delivery cannot be taken back. Needs posts:expedite, the instance and blog settings that allow it, and the agent publish policy (shares its daily limit). It never publishes on the site: posts not yet published are refused (not_published).',
  requiredScope: 'posts:expedite',
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: deliverNowInput,
  returnsUntrustedContent: true,
  async handler(input, ctx) {
    const { post: current } = await ctx.services.posts.getPost(ctx.principal, input.post_id);
    ctx.assertBlog(current.blogId);
    // Only the confirming call delivers (and counts with publishes).
    if (input.confirm_token) await ctx.checkQuota('publishes', current.blogId);
    const result = await ctx.services.posts.agentDeliverNow(ctx.principal, input.post_id, {
      confirmToken: input.confirm_token ?? null,
    });
    if (result.status === 'delivered') {
      return {
        status: 'delivered',
        post: postJson(result.post),
        revision: revisionJson(result.revision, false),
      };
    }
    return {
      status: 'confirmation_required',
      post_id: result.postId,
      title: result.title,
      revision_id: result.revisionId,
      revision_number: result.revisionNumber,
      destination_servers: result.destinations.servers,
      destination_followers: result.destinations.followers,
      federation_due_at: result.federationDueAt,
      confirm_token: result.confirmToken,
      confirm_after: result.confirmAfter,
      expires_at: result.expiresAt,
      next_step:
        'To deliver, call deliver_now again with this confirm_token after confirm_after and before expires_at.',
    };
  },
};

async function revisionOrThrow(
  ctx: Parameters<AgentToolDefinition['handler']>[1],
  revisionId: string,
): Promise<RevisionRecord> {
  const revision = await ctx.services.context.repo.getRevision(revisionId);
  if (!revision) throw new DomainError('not_found', 'revision not found');
  return revision;
}

async function blogOfRevision(
  ctx: Parameters<AgentToolDefinition['handler']>[1],
  revisionId: string,
): Promise<string> {
  return (await revisionOrThrow(ctx, revisionId)).blogId;
}

export const BUILTIN_TOOLS = [
  listBlogs,
  listPosts,
  getPost,
  createDraft,
  updateDraft,
  suggestEdits,
  renderPreview,
  requestUploadUrl,
  finalizeAsset,
  uploadAssetInline,
  requestReview,
  publish,
  deliverNow,
] as const;
