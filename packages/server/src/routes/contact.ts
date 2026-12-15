import {
  CONTACT_LIMITS,
  CONTACT_WEBHOOK_FORMATS,
  DomainError,
  MAX_WEBHOOK_URL_LENGTH,
  type ContactFormRef,
  type PublicContactForm,
} from '@m-ai-blog/core';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { deliverContact } from '../contact-delivery.ts';
import { parseJson } from '../http.ts';
import { requireSameOrigin } from '../middleware/same-origin.ts';
import { principalOf, requirePrincipal } from '../middleware/principal.ts';
import { publicOrigin } from '../oauth/provider.ts';
import {
  CONTACT_TURNSTILE_ACTION,
  MAX_TURNSTILE_TOKEN_LENGTH,
  verifyTurnstile,
} from '../turnstile.ts';
import type { AppEnv } from '../types.ts';

/** Per-IP burst limit of submissions (keep in sync with CONTACT_LIMITER in wrangler.jsonc). */
export const CONTACT_BURST_LIMIT = { limit: 5, period: 60 } as const;

export const contactSubmissionSchema = z.object({
  name: z.string().max(CONTACT_LIMITS.name),
  email: z.string().max(CONTACT_LIMITS.email).nullable().optional(),
  subject: z.string().max(CONTACT_LIMITS.subject),
  body: z.string().max(CONTACT_LIMITS.body),
  /** Honeypot: hidden from people, filled in by naive bots. */
  website: z.string().max(500).optional(),
  turnstileToken: z.string().max(MAX_TURNSTILE_TOKEN_LENGTH),
});

export const contactSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  recipientUserIds: z.array(z.string().min(1).max(64)).max(50).optional(),
  webhookUrl: z.string().max(MAX_WEBHOOK_URL_LENGTH).nullable().optional(),
  webhookFormat: z.enum(CONTACT_WEBHOOK_FORMATS as [string, ...string[]]).optional(),
  regenerateWebhookSecret: z.boolean().optional(),
});

const notFoundResponse = (c: Context<AppEnv>) => c.json({ error: 'not_found' }, 404);

const clientIp = (c: Context<AppEnv>): string | null =>
  c.req.header('cf-connecting-ip')?.trim() || null;

/**
 * Takes one submission for an open form: per-IP burst limit, body checks, honeypot, Turnstile
 * (Siteverify with the visitor's IP), then the daily limit and the queue (ContactService.accept).
 */
async function submit(c: Context<AppEnv>, form: PublicContactForm | null): Promise<Response> {
  const secret = c.env?.TURNSTILE_SECRET_KEY?.trim();
  // Fail closed: no open form, or no secret to verify with.
  if (!form || !secret) return notFoundResponse(c);
  const ip = clientIp(c);
  const limiter = c.env?.CONTACT_LIMITER;
  if (limiter) {
    const { success } = await limiter.limit({ key: `contact:${ip ?? 'unknown'}` });
    if (!success) {
      throw new DomainError('rate_limited', 'too many messages from this address', {
        reason: 'contact_burst_limit',
        retry_after: CONTACT_BURST_LIMIT.period,
      });
    }
  }
  const input = await parseJson(c, contactSubmissionSchema);
  // A bot filled in the hidden field: answer like a success and drop the message.
  if (input.website?.trim()) return c.json({ status: 'accepted' }, 202);
  const verified = await verifyTurnstile({
    secret,
    token: input.turnstileToken,
    remoteip: ip,
    expectedHostname: new URL(publicOrigin(c.env ?? {}, c.req.url)).hostname,
    expectedAction: CONTACT_TURNSTILE_ACTION,
  });
  if (!verified.ok) {
    throw new DomainError('validation', 'the anti-spam check failed; please try again', {
      reason: 'captcha_failed',
    });
  }
  const { job, queued } = await c.var.services.contact.accept(form.ref, input);
  if (!queued) {
    // No queue bound (some local setups): deliver after the response.
    const delivery = deliverContact(c.var.services, job, {
      mailer: c.var.contactMailer,
      origin: publicOrigin(c.env ?? {}, c.req.url),
    }).catch((error: unknown) => console.error('contact delivery failed', error));
    try {
      c.executionCtx.waitUntil(delivery);
    } catch {
      await delivery;
    }
  }
  return c.json({ status: 'accepted' }, 202);
}

/** POST /api/contact (the instance operator) and /api/contact/blogs/:handle. Public. */
export const contactRoutes = new Hono<AppEnv>()
  .use(requireSameOrigin())
  .post('/', async (c) => submit(c, await c.var.services.contact.getPublicInstanceForm()))
  .post('/blogs/:handle', async (c) =>
    submit(c, await c.var.services.contact.getPublicBlogForm(c.req.param('handle'))),
  );

const settingsHandlers = (ref: (c: Context<AppEnv>) => ContactFormRef) =>
  new Hono<AppEnv>()
    .use(requirePrincipal())
    .get('/', async (c) => c.json(await c.var.services.contact.getSettings(principalOf(c), ref(c))))
    .put('/', async (c) => {
      const input = await parseJson(c, contactSettingsSchema);
      const { webhookFormat, ...rest } = input;
      return c.json(
        await c.var.services.contact.updateSettings(principalOf(c), ref(c), {
          ...rest,
          ...(webhookFormat && { webhookFormat: webhookFormat as 'generic' | 'slack' | 'discord' }),
        }),
      );
    });

/** GET / PUT /api/site/contact: the instance operator's form (instance admins, web session). */
export const siteContactRoutes = settingsHandlers(() => ({ kind: 'instance' }));

/** GET / PUT /api/blogs/:id/contact: a blog's form (owners / admins of the blog, web session). */
export const blogContactRoutes = new Hono<AppEnv>().route(
  '/:id/contact',
  settingsHandlers((c) => ({ kind: 'blog', blogId: c.req.param('id') ?? '' })),
);
