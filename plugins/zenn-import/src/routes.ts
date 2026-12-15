import { DomainError, isDomainError } from '@m-ai-blog/core';
import type { PluginContext, PluginRequestEnv } from '@m-ai-blog/plugin-sdk';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { PreviewSource, ZennImportService } from './service.ts';
import { APPROVE_BATCH } from './service.ts';
import { PLUGIN_NAME, type ZennImportSettings } from './settings.ts';

type Env = { Bindings: PluginRequestEnv };

export const API = `/api/plugins/${PLUGIN_NAME}`;

const STATUS = {
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  invalid_state: 409,
  validation: 400,
  gone: 410,
  payload_too_large: 413,
  unsupported_media_type: 415,
  rate_limited: 429,
} as const;

const canonical = z.enum(['zenn', 'self']);

const previewJson = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('github'),
    blogId: z.string().min(1).max(64),
    url: z.string().trim().min(1).max(500),
    branch: z.string().trim().max(200).nullish(),
    zennUsername: z.string().trim().max(64).nullish(),
  }),
  z.object({
    kind: z.literal('zenn'),
    blogId: z.string().min(1).max(64),
    username: z.string().trim().min(1).max(64),
    confirmOwnArticles: z.boolean(),
  }),
]);

const runSchema = z.object({
  items: z
    .array(
      z.object({
        index: z.number().int().min(0),
        slug: z.string().trim().max(100).nullish(),
        canonical: canonical.optional(),
      }),
    )
    .max(2000),
  canonical: canonical.optional(),
  publishedAs: z.enum(['review', 'draft']).optional(),
});

const approveSchema = z.object({
  postIds: z.array(z.string().min(1).max(64)).min(1).max(APPROVE_BATCH),
  deliver: z.boolean().default(false),
  listInFeed: z.boolean().default(false),
});

async function parse<T extends z.ZodType>(c: Context<Env>, schema: T): Promise<z.output<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new DomainError('validation', 'invalid request body', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return parsed.data;
}

const field = (form: Record<string, unknown>, key: string): string | null => {
  const value = form[key];
  return typeof value === 'string' ? value : null;
};

/** Web API of the importer (web session only; agents use the import_zenn MCP tool). */
export function createRoutes(
  plugin: PluginContext<ZennImportSettings>,
  service: ZennImportService,
) {
  const app = new Hono<Env>();

  app.onError((error, c) => {
    if (isDomainError(error)) {
      return c.json(
        {
          error: error.code,
          message: error.message,
          ...(error.details && { details: error.details }),
        },
        STATUS[error.code],
      );
    }
    console.error('zenn-import route failed', error);
    return c.json({ error: 'internal_error' }, 500);
  });

  const sessionOf = async (c: Context<Env>) => {
    const principal = await c.env.principal();
    if (!principal) throw new DomainError('forbidden', 'sign in first', { reason: 'unauthorized' });
    if (principal.via !== 'session') {
      throw new DomainError('forbidden', 'a web session is required', {
        reason: 'session_required',
      });
    }
    return principal;
  };

  app.get(`${API}/config`, async (c) => {
    await sessionOf(c);
    const settings = await plugin.settings();
    return c.json({
      allowZennUsername: settings.allowZennUsername,
      maxArticles: settings.maxArticles,
      maxArchiveMb: settings.maxArchiveMb,
      defaultCanonical: settings.defaultCanonical,
      approveBatch: APPROVE_BATCH,
    });
  });

  app.get(`${API}/jobs`, async (c) => {
    const principal = await sessionOf(c);
    const blogId = c.req.query('blogId');
    if (!blogId) throw new DomainError('validation', 'blogId is required');
    return c.json({ jobs: await service.listJobs(principal, blogId) });
  });

  // JSON (github / zenn) or multipart (zip / markdown file).
  app.post(`${API}/previews`, async (c) => {
    const principal = await sessionOf(c);
    const type = c.req.header('content-type') ?? '';
    if (!type.startsWith('multipart/form-data')) {
      const input = await parse(c, previewJson);
      const source: PreviewSource =
        input.kind === 'github'
          ? {
              kind: 'github',
              url: input.url,
              branch: input.branch ?? null,
              zennUsername: input.zennUsername ?? null,
            }
          : {
              kind: 'zenn',
              username: input.username,
              confirmOwnArticles: input.confirmOwnArticles,
            };
      return c.json(await service.preview(principal, input.blogId, source), 201);
    }
    const settings = await plugin.settings();
    const limit = settings.maxArchiveMb * 1024 * 1024 + 64 * 1024;
    const length = Number(c.req.header('content-length') ?? '');
    if (Number.isFinite(length) && length > limit) {
      throw new DomainError('payload_too_large', `at most ${settings.maxArchiveMb} MB`);
    }
    const form = await c.req.parseBody();
    const blogId = field(form, 'blogId');
    const upload = form.file;
    if (!blogId || !(upload instanceof File)) {
      throw new DomainError('validation', 'blogId and file are required');
    }
    if (upload.size > settings.maxArchiveMb * 1024 * 1024) {
      throw new DomainError('payload_too_large', `at most ${settings.maxArchiveMb} MB`);
    }
    const zennUsername = field(form, 'zennUsername');
    const isMarkdown = /\.(md|markdown)$/i.test(upload.name);
    const source: PreviewSource = isMarkdown
      ? { kind: 'markdown', text: await upload.text(), filename: upload.name, zennUsername }
      : {
          kind: 'zip',
          bytes: new Uint8Array(await upload.arrayBuffer()),
          filename: upload.name,
          zennUsername,
        };
    return c.json(await service.preview(principal, blogId, source), 201);
  });

  app.get(`${API}/jobs/:id`, async (c) =>
    c.json(await service.view(await sessionOf(c), c.req.param('id'))),
  );

  app.delete(`${API}/jobs/:id`, async (c) => {
    await service.discard(await sessionOf(c), c.req.param('id'));
    return c.body(null, 204);
  });

  app.post(`${API}/jobs/:id/run`, async (c) => {
    const principal = await sessionOf(c);
    return c.json(await service.run(principal, c.req.param('id'), await parse(c, runSchema)));
  });

  app.post(`${API}/jobs/:id/approve`, async (c) => {
    const principal = await sessionOf(c);
    const input = await parse(c, approveSchema);
    const result = await service.approve(principal, c.req.param('id'), input);
    return c.json({ ...result, job: await service.view(principal, c.req.param('id')) });
  });

  return app;
}
