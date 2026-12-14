import { Hono } from 'hono';
import { parseJson } from '../http.ts';
import { principalOf, requirePrincipal } from '../middleware/principal.ts';
import { addMemberSchema, createBlogSchema } from '../schemas.ts';
import type { AppEnv } from '../types.ts';

export const blogRoutes = new Hono<AppEnv>()
  .use(requirePrincipal())
  .get('/', async (c) => {
    const blogs = await c.var.services.blogs.listMyBlogs(principalOf(c));
    return c.json({ blogs });
  })
  .post('/', async (c) => {
    const { kind, ...input } = await parseJson(c, createBlogSchema);
    const principal = principalOf(c);
    const result =
      kind === 'org'
        ? await c.var.services.blogs.createOrgBlog(principal, input)
        : await c.var.services.blogs.createUserBlog(principal, input);
    return c.json(result, 201);
  })
  .get('/:id', async (c) => {
    const result = await c.var.services.blogs.getBlog(c.req.param('id'));
    return c.json(result);
  })
  .post('/:id/members', async (c) => {
    const input = await parseJson(c, addMemberSchema);
    const result = await c.var.services.blogs.addOrgMember(principalOf(c), c.req.param('id'), {
      role: input.role,
      ...(input.userId !== undefined && { userId: input.userId }),
      ...(input.email !== undefined && { email: input.email }),
    });
    return c.json(result, 201);
  });
