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
import { isPublicDeployment } from '../deployment.ts';
import { parseJson } from '../http.ts';
import { requireSameOrigin } from '../middleware/same-origin.ts';
import { principalOf, requirePrincipal } from '../middleware/principal.ts';
import { publicOrigin } from '../oauth/provider.ts';
import {
  CONTACT_TURNSTILE_ACTION,
  MAX_TURNSTILE_TOKEN_LENGTH,
  turnstileKeysOf,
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
 * Rate-limit key for an address: IPv4 as is, IPv6 cut to its /64 (one subscriber usually holds a
 * whole /64, so per-address keys would let them rotate through it).
 */
export function contactRateLimitKey(ip: string | null): string {
  return addressRateLimitKey('contact', ip);
}

/** Like contactRateLimitKey, under another prefix (e.g. `search`). */
export function addressRateLimitKey(prefix: string, ip: string | null): string {
  if (!ip) return `${prefix}:unknown`;
  if (!ip.includes(':')) return `${prefix}:${ip}`;
  const address = ip
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '');
  const [head = '', tail] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  // An embedded IPv4 tail (::ffff:1.2.3.4) is two hextets wide.
  const width = (parts: string[]) => parts.reduce((n, p) => n + (p.includes('.') ? 2 : 1), 0);
  const fill =
    tail === undefined ? [] : Array(Math.max(0, 8 - width(left) - width(right))).fill('0');
  const hextets = [...left, ...fill, ...right]
    .slice(0, 4)
    .map((p) => (p || '0').replace(/^0+(?=.)/, ''));
  return `${prefix}:${hextets.join(':')}::/64`;
}

let warnedNoLimiter = false;

/**
 * Takes one submission for an open form: per-IP burst limit, body checks, honeypot, Turnstile
 * (Siteverify with the visitor's IP), then the daily limit and the queue (ContactService.accept).
 */
async function submit(c: Context<AppEnv>, form: PublicContactForm | null): Promise<Response> {
  // Fail closed: no open form, or no usable keys (missing, or test keys on a public deployment).
  const secret = turnstileKeysOf(c.env ?? {})?.secret;
  if (!form || !secret) return notFoundResponse(c);
  const ip = clientIp(c);
  const limiter = c.env?.CONTACT_LIMITER;
  if (limiter) {
    const { success } = await limiter.limit({ key: contactRateLimitKey(ip) });
    if (!success) {
      throw new DomainError('rate_limited', 'too many messages from this address', {
        reason: 'contact_burst_limit',
        retry_after: CONTACT_BURST_LIMIT.period,
      });
    }
  } else if (!warnedNoLimiter && isPublicDeployment(c.env?.BETTER_AUTH_URL)) {
    warnedNoLimiter = true;
    console.warn('CONTACT_LIMITER is not bound: contact forms have no per-address burst limit');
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
