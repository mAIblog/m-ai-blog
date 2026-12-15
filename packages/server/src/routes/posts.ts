import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { parseJson, parseQuery } from '../http.ts';
import { principalOf, requirePrincipal, requireWebSession } from '../middleware/principal.ts';
import {
  approveSchema,
  createPostSchema,
  diffQuery,
  getPostQuery,
  listPostsQuery,
  reviewSchema,
  revisionsQuery,
  updatePostSchema,
} from '../schemas.ts';
import type { AppEnv } from '../types.ts';

// If-Match: "<revisionId>" is accepted as an alternative to baseRevisionId.
const ifMatchRevision = (header: string | undefined): string | undefined =>
  header?.trim().replace(/^W\//, '').replace(/^"|"$/g, '') || undefined;

export const postRoutes = new Hono<AppEnv>()
  // Revision history and diffs are readable without a session (governed by display level).
  .get('/:id/revisions', async (c) => {
    const { scope } = parseQuery(c, revisionsQuery);
    const principal = c.get('principal');
    if (scope === 'all') {
      if (!principal) return c.json({ error: 'unauthorized' }, 401);
      const revisions = await c.var.services.revisions.listAll(principal, c.req.param('id'));
      return c.json({ revisions });
    }
    return c.json(await c.var.services.revisions.history(principal, c.req.param('id')));
  })
  .get('/:id/diff', async (c) => {
    const query = parseQuery(c, diffQuery);
    return c.json(
      await c.var.services.revisions.diff(c.get('principal'), c.req.param('id'), query),
    );
  })
  .use(requirePrincipal())
  .get('/', async (c) => {
    const { blogId, status, limit, offset } = parseQuery(c, listPostsQuery);
    const posts = await c.var.services.posts.listPosts(principalOf(c), blogId, {
      visibility: status,
      limit,
      offset,
    });
    return c.json({ posts });
  })
  .post('/', async (c) => {
    const input = await parseJson(c, createPostSchema);
    return c.json(await c.var.services.posts.createDraft(principalOf(c), input), 201);
  })
  .get('/:id', async (c) => {
    const { version } = parseQuery(c, getPostQuery);
    const result = await c.var.services.posts.getPost(principalOf(c), c.req.param('id'), version);
    c.header('ETag', `"${result.revision.id}"`);
    return c.json(result);
  })
  .patch('/:id', async (c) => {
    const { baseRevisionId, frontmatter, slug, ...rest } = await parseJson(c, updatePostSchema);
    const base = baseRevisionId ?? ifMatchRevision(c.req.header('If-Match'));
    if (!base) {
      throw new HTTPException(428, {
        res: Response.json(
          { error: 'precondition_required', message: 'baseRevisionId or If-Match is required' },
          { status: 428 },
        ),
      });
    }
    const result = await c.var.services.posts.updateDraft(principalOf(c), c.req.param('id'), {
      ...rest,
      ...(frontmatter !== undefined && { frontmatter }),
      ...(slug !== undefined && { slug }),
      baseRevisionId: base,
    });
    c.header('ETag', `"${result.revision.id}"`);
    return c.json(result, result.created ? 201 : 200);
  })
  .delete('/:id', async (c) => {
    await c.var.services.posts.deletePost(principalOf(c), c.req.param('id'));
    return c.body(null, 204);
  })
  .post('/:id/review', async (c) => {
    const input = await parseJson(c, reviewSchema);
    const post = await c.var.services.posts.requestReview(principalOf(c), c.req.param('id'), input);
    return c.json({ post });
  })
  .delete('/:id/review', async (c) => {
    const post = await c.var.services.posts.cancelSchedule(principalOf(c), c.req.param('id'));
    return c.json({ post });
  })
  // Approval is human-only: requires a Better Auth web session, never an agent token.
  .post('/:id/approve', requireWebSession(), async (c) => {
    const { publishAt, ...input } = await parseJson(c, approveSchema);
    const result = await c.var.services.posts.approve(principalOf(c), c.req.param('id'), {
      ...input,
      publishAt: publishAt ? new Date(publishAt) : null,
    });
    return c.json(result);
  })
  // 今すぐ配信: skips what is left of the wait (site publish of a scheduled revision, delivery
  // to other servers / RSS). Human-only like approve (never an agent token / MCP).
  .post('/:id/deliver-now', requireWebSession(), async (c) =>
    c.json(await c.var.services.posts.deliverNow(principalOf(c), c.req.param('id'))),
  )
  // 配信を取り消す: the post stays on the site; deliver-now resumes the delivery.
  .post('/:id/withhold-delivery', requireWebSession(), async (c) =>
    c.json({
      post: await c.var.services.posts.withholdDelivery(principalOf(c), c.req.param('id')),
    }),
  )
  .get('/:id/publish-schedule', async (c) => {
    const { post } = await c.var.services.posts.getPost(principalOf(c), c.req.param('id'), 'head');
    return c.json({
      status: post.status,
      scheduledAt: post.scheduledAt,
      revisionId: post.status === 'scheduled' ? post.headRevisionId : null,
    });
  })
  .delete('/:id/publish-schedule', async (c) => {
    const post = await c.var.services.posts.cancelSchedule(principalOf(c), c.req.param('id'));
    return c.json({ post });
  })
  .post('/:id/unpublish', async (c) => {
    const post = await c.var.services.posts.unpublish(principalOf(c), c.req.param('id'));
    return c.json({ post });
  });
