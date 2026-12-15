import { DomainError, isDomainError } from '@m-ai-blog/core';
import type { PluginContext, PluginRequestEnv } from '@m-ai-blog/plugin-sdk';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { I18nService } from './service.ts';
import { PLUGIN_NAME, type I18nSettings } from './settings.ts';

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

const localeSchema = z.object({ locale: z.string().trim().min(2).max(35) });
const translationSchema = localeSchema.extend({
  title: z.string().trim().min(1).max(200).optional(),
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

/** Editor API of translation groups (web session only; agents use translate_post). */
export function createRoutes(plugin: PluginContext<I18nSettings>, service: I18nService) {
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
    console.error('i18n route failed', error);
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
    const settings = await plugin.settings();
    return c.json({ defaultLocale: settings.defaultLocale, locales: settings.locales });
  });

  app.get(`${API}/posts/:postId`, async (c) =>
    c.json(await service.overview(await sessionOf(c), c.req.param('postId'))),
  );

  app.put(`${API}/posts/:postId/locale`, async (c) => {
    const principal = await sessionOf(c);
    const { locale } = await parse(c, localeSchema);
    return c.json(await service.setLocale(principal, c.req.param('postId'), locale));
  });

  app.post(`${API}/posts/:postId/translations`, async (c) => {
    const principal = await sessionOf(c);
    const input = await parse(c, translationSchema);
    const result = await service.createTranslation(principal, c.req.param('postId'), input);
    return c.json(
      {
        created: result.created,
        locale: result.locale,
        post: result.post,
        revision: result.revision,
      },
      result.created ? 201 : 200,
    );
  });

  return app;
}
