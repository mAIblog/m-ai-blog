import { Hono } from 'hono';
import { parseJson, parseQuery } from '../http.ts';
import { principalOf, requirePrincipal } from '../middleware/principal.ts';
import {
  agentPolicySchema,
  createSuggestionsSchema,
  previewLinkSchema,
  suggestionsQuery,
} from '../schemas.ts';
import type { AppEnv } from '../types.ts';

/** /api/posts/:id/suggestions and /api/posts/:id/preview-link */
export const postAgentRoutes = new Hono<AppEnv>()
  .get('/:id/suggestions', requirePrincipal(), async (c) => {
    const { status } = parseQuery(c, suggestionsQuery);
    const suggestions = await c.var.services.suggestions.list(
      principalOf(c),
      c.req.param('id'),
      status,
    );
    return c.json({ suggestions });
  })
  .post('/:id/suggestions', requirePrincipal(), async (c) => {
    const input = await parseJson(c, createSuggestionsSchema);
    const { post } = await c.var.services.posts.getPost(principalOf(c), c.req.param('id'));
    const revision = await c.var.services.context.repo.getRevision(input.revisionId);
    if (!revision || revision.postId !== post.id) return c.json({ error: 'not_found' }, 404);
    const suggestions = await c.var.services.suggestions.create(
      principalOf(c),
      input.revisionId,
      input.suggestions,
    );
    return c.json({ suggestions }, 201);
  })
  .post('/:id/preview-link', requirePrincipal(), async (c) => {
    const input = await parseJson(c, previewLinkSchema);
    const link = await c.var.services.previews.createLink(principalOf(c), c.req.param('id'), input);
    return c.json({ ...link, url: new URL(link.path, c.req.url).toString() }, 201);
  });

/** /api/suggestions/:id/{accept,reject}: human review in the editor. */
export const suggestionRoutes = new Hono<AppEnv>()
  .post('/:id/accept', requirePrincipal(), async (c) =>
    c.json(await c.var.services.suggestions.accept(principalOf(c), c.req.param('id'))),
  )
  .post('/:id/reject', requirePrincipal(), async (c) =>
    c.json({
      suggestion: await c.var.services.suggestions.reject(principalOf(c), c.req.param('id')),
    }),
  );

/** /api/blogs/:id/agent-policy */
export const agentPolicyRoutes = new Hono<AppEnv>()
  .get('/:id/agent-policy', requirePrincipal(), async (c) =>
    c.json(await c.var.services.agentPolicies.get(principalOf(c), c.req.param('id'))),
  )
  .put('/:id/agent-policy', requirePrincipal(), async (c) => {
    const input = await parseJson(c, agentPolicySchema);
    return c.json(
      await c.var.services.agentPolicies.update(principalOf(c), c.req.param('id'), input),
    );
  });
