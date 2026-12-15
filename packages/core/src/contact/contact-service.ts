import type { Id } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import type { JobMessage } from '../ports.ts';
import type { Principal } from '../principal.ts';
import type { ActorRecord, BlogRecord } from '../repository.ts';
import { audit } from '../services/audit.ts';
import type { ServiceContext } from '../services/context.ts';
import {
  getBlogAccess,
  loadBlog,
  requireBlogCapability,
  requireInstanceAdmin,
  requireSessionPrincipal,
} from '../services/permissions.ts';
import { CONTACT_DAILY_LIMIT, normalizeContactInput, type ContactFormLabel } from './message.ts';
import {
  CONTACT_WEBHOOK_FORMATS,
  contactFormKey,
  type ContactFormRecord,
  type ContactFormRef,
  type ContactUser,
  type ContactWebhookFormat,
} from './repository.ts';
import {
  generateWebhookSecret,
  maskWebhookSecret,
  validateWebhookUrl,
  webhookHostOf,
} from './webhook.ts';

/** At most this many email recipients per form. */
export const MAX_CONTACT_RECIPIENTS = 10;

export type ContactDeliverJob = Extract<JobMessage, { type: 'contact.deliver' }>;

/** What the public page of an open form needs. */
export interface PublicContactForm {
  ref: ContactFormRef;
  siteName: string;
  /** Turnstile site key (the form is never open without one). */
  siteKey: string;
  blog: { id: Id; handle: string; title: string } | null;
  /** On a blog form: whether the instance operator's form is open (to point visitors there). */
  instanceFormOpen: boolean;
}

/** Settings as the managers of a form see them (the webhook secret is masked). */
export interface ContactSettings {
  form: ContactFormRef['kind'];
  enabled: boolean;
  /** Turnstile keys are set: without them no form can be enabled. */
  captchaConfigured: boolean;
  /** Selected recipients that may still receive (verified, active, allowed). */
  recipients: ContactUser[];
  /** Everyone who may be selected: verified admins / owners and admins of the blog. */
  candidates: ContactUser[];
  webhookUrl: string | null;
  webhookFormat: ContactWebhookFormat;
  webhookSecretMasked: string | null;
  /**
   * false when the user who set the webhook no longer manages the form (left, demoted,
   * suspended, deleted): nothing is posted until a manager enters the URL again.
   */
  webhookActive: boolean;
  /**
   * At least one destination would receive a message now: a selected recipient who is still
   * allowed (and email can be sent), or an active webhook. An enabled form without one is not
   * published (404) until this is fixed.
   */
  deliverable: boolean;
  /** The public page is up and takes messages (enabled, Turnstile keys, deliverable). */
  published: boolean;
  /** Email can actually be sent (EMAIL + MAIL_FROM, or local development). */
  emailAvailable: boolean;
  dailyLimit: number;
  /** Messages accepted today (UTC) and whether the daily limit was reached. */
  todayCount: number;
  limitReachedToday: boolean;
}

export interface ContactSettingsUpdate {
  enabled?: boolean;
  recipientUserIds?: Id[];
  webhookUrl?: string | null;
  webhookFormat?: ContactWebhookFormat;
  /** Replaces the HMAC key of a generic webhook. */
  regenerateWebhookSecret?: boolean;
}

export interface ContactDeliveryPlan {
  label: ContactFormLabel;
  recipients: ContactUser[];
  /** null also when the user who set it no longer manages the form. */
  webhook: { url: string; format: ContactWebhookFormat; secret: string | null } | null;
}

export interface ContactSubmission {
  name: string;
  email?: string | null;
  subject: string;
  body: string;
}

const secondsToNextUtcDay = (now: Date): number => {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
};

/**
 * Contact forms (design §6.2): the instance operator's form and one per blog, both off by default.
 * Messages are never stored: an accepted message goes to the job queue, which emails it to the
 * chosen recipients and / or posts it to a webhook.
 */
export class ContactService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  /** Turnstile site key when both keys are configured; forms stay closed without it. */
  get captchaSiteKey(): string | null {
    return this.#ctx.config.contactCaptchaSiteKey;
  }

  /**
   * Whether the form is public and accepts messages: enabled, the instance has Turnstile keys, and
   * at least one destination would really receive a message (see #destinations).
   */
  async isOpen(ref: ContactFormRef): Promise<boolean> {
    if (!this.captchaSiteKey) return false;
    const record = await this.#ctx.repo.getContactForm(ref);
    if (!record.enabled) return false;
    return this.#deliverable(await this.#destinations(ref, record, null));
  }

  async getPublicInstanceForm(): Promise<PublicContactForm | null> {
    const siteKey = this.captchaSiteKey;
    if (!siteKey || !(await this.isOpen({ kind: 'instance' }))) return null;
    const site = await this.#ctx.repo.getSiteSettings();
    return {
      ref: { kind: 'instance' },
      siteName: site.name,
      siteKey,
      blog: null,
      instanceFormOpen: true,
    };
  }

  /** The open form of the blog at /@handle, or null. */
  async getPublicBlogForm(handle: string): Promise<PublicContactForm | null> {
    const siteKey = this.captchaSiteKey;
    if (!siteKey) return null;
    const { repo } = this.#ctx;
    const actor = await repo.findActorByHandle(handle);
    const blog = actor ? await repo.getBlogByActorId(actor.id) : null;
    if (!actor || !blog) return null;
    const ref: ContactFormRef = { kind: 'blog', blogId: blog.id };
    if (!(await this.isOpen(ref))) return null;
    const [site, instanceFormOpen] = await Promise.all([
      repo.getSiteSettings(),
      this.isOpen({ kind: 'instance' }),
    ]);
    return {
      ref,
      siteName: site.name,
      siteKey,
      blog: { id: blog.id, handle: actor.handle, title: blog.title },
      instanceFormOpen,
    };
  }

  async getSettings(principal: Principal, ref: ContactFormRef): Promise<ContactSettings> {
    await this.#authorize(principal, ref);
    return this.#settingsOf(ref, await this.#ctx.repo.getContactForm(ref));
  }

  /**
   * Web session only (like the terms and privacy policy): the form decides where visitors'
   * messages go. Returns the new webhook secret once, when one was created.
   */
  async updateSettings(
    principal: Principal,
    ref: ContactFormRef,
    patch: ContactSettingsUpdate,
  ): Promise<ContactSettings & { webhookSecret: string | null }> {
    const blog = await this.#authorize(principal, ref);
    const { repo } = this.#ctx;
    const current = await repo.getContactForm(ref);
    const next: Partial<ContactFormRecord> = {};

    if (patch.recipientUserIds !== undefined) {
      const ids = [...new Set(patch.recipientUserIds)];
      if (ids.length > MAX_CONTACT_RECIPIENTS) {
        throw new DomainError('validation', `at most ${MAX_CONTACT_RECIPIENTS} recipients`, {
          field: 'recipientUserIds',
        });
      }
      const allowed = new Set((await this.#candidates(ref, blog)).map((u) => u.id));
      const refused = ids.filter((id) => !allowed.has(id));
      if (refused.length > 0) {
        throw new DomainError(
          'validation',
          'recipients must be owners or admins with a verified email address',
          { field: 'recipientUserIds', reason: 'recipient_not_allowed' },
        );
      }
      next.recipientUserIds = ids;
    }
    if (patch.webhookFormat !== undefined) {
      if (!CONTACT_WEBHOOK_FORMATS.includes(patch.webhookFormat)) {
        throw new DomainError('validation', 'unknown webhook format', { field: 'webhookFormat' });
      }
      next.webhookFormat = patch.webhookFormat;
    }
    if (patch.webhookUrl !== undefined) {
      next.webhookUrl = patch.webhookUrl?.trim() ? validateWebhookUrl(patch.webhookUrl).href : null;
    }

    const url = next.webhookUrl !== undefined ? next.webhookUrl : current.webhookUrl;
    const format = next.webhookFormat ?? current.webhookFormat;
    const urlChanged = next.webhookUrl !== undefined && next.webhookUrl !== current.webhookUrl;
    // The webhook belongs to whoever entered its URL; it stops when that user loses the form.
    if (urlChanged) next.webhookSetByUserId = url ? principal.userId : null;
    let createdSecret: string | null = null;
    if (!url || format !== 'generic') {
      if (current.webhookSecret) next.webhookSecret = null;
    } else if (!current.webhookSecret || urlChanged || patch.regenerateWebhookSecret) {
      // A new URL always gets a new key, so a key shown to an earlier receiver is never reused.
      createdSecret = generateWebhookSecret();
      next.webhookSecret = createdSecret;
    }

    if (patch.enabled !== undefined) next.enabled = patch.enabled;
    const enabled = next.enabled ?? current.enabled;
    const recipients = next.recipientUserIds ?? current.recipientUserIds;
    if (enabled) {
      if (!this.captchaSiteKey) {
        throw new DomainError(
          'invalid_state',
          'set TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY before enabling a contact form',
          { reason: 'captcha_not_configured' },
        );
      }
      if (recipients.length > 0 && !this.#ctx.config.contactEmailAvailable) {
        throw new DomainError(
          'invalid_state',
          'this instance cannot send email (EMAIL / MAIL_FROM are not configured)',
          { reason: 'email_unavailable' },
        );
      }
      if (recipients.length === 0 && !url) {
        throw new DomainError(
          'validation',
          'choose an email recipient or a webhook before enabling the form',
          { reason: 'no_delivery_method' },
        );
      }
      // Turning the form on: a stopped webhook (its setter no longer manages the form) or
      // recipients who lost their verified address do not count.
      if (!current.enabled) {
        const destinations = await this.#destinations(ref, { ...current, ...next }, blog);
        if (!this.#deliverable(destinations)) {
          throw new DomainError(
            'validation',
            'none of the chosen destinations can receive messages',
            { reason: 'no_delivery_method' },
          );
        }
      }
    }

    const saved =
      Object.keys(next).length === 0
        ? current
        : await repo.saveContactForm(ref, next, principal.userId);
    if (Object.keys(next).length > 0) {
      await audit(this.#ctx, principal, {
        blogId: ref.kind === 'blog' ? ref.blogId : null,
        action: 'contact.update',
        metadata: {
          form: ref.kind,
          enabled: saved.enabled,
          recipients: saved.recipientUserIds.length,
          webhookHost: webhookHostOf(saved.webhookUrl),
          webhookFormat: saved.webhookFormat,
          ...(createdSecret && { webhookSecret: 'created' }),
        },
      });
    }
    return { ...(await this.#settingsOf(ref, saved, blog)), webhookSecret: createdSecret };
  }

  /**
   * Accepts a message for an open form (the caller already checked Turnstile and the per-IP
   * burst limit): validates it, counts it against the form's daily limit and queues the delivery.
   * Returns the job; `queued` is false when there is no queue and the caller delivers inline.
   */
  async accept(
    ref: ContactFormRef,
    input: ContactSubmission,
  ): Promise<{ job: ContactDeliverJob; queued: boolean }> {
    const { repo, clock, jobs } = this.#ctx;
    if (!(await this.isOpen(ref))) throw notFound('contact form');
    const normalized = normalizeContactInput(input);
    if (!normalized.ok) {
      throw new DomainError('validation', `invalid ${normalized.field}`, {
        field: normalized.field,
      });
    }
    const now = clock.now();
    const count = await repo.hitContactDailyCount(
      contactFormKey(ref),
      now.toISOString().slice(0, 10),
    );
    if (count > CONTACT_DAILY_LIMIT) {
      throw new DomainError('rate_limited', 'this form received too many messages today', {
        reason: 'contact_daily_limit',
        limit: CONTACT_DAILY_LIMIT,
        retry_after: secondsToNextUtcDay(now),
      });
    }
    const job: ContactDeliverJob = {
      type: 'contact.deliver',
      // Lets receivers spot a retried delivery (generic payload `id`, X-MAIblog-Delivery header).
      id: crypto.randomUUID(),
      form: ref,
      message: normalized.message,
      receivedAt: now.toISOString(),
    };
    if (!jobs) return { job, queued: false };
    await jobs.send(job);
    return { job, queued: true };
  }

  /**
   * Where a queued message goes now: the recipients still selected and still allowed (verified,
   * active, owner / admin), and the webhook. null when the form was turned off or the blog is gone.
   */
  async planDelivery(
    job: Pick<ContactDeliverJob, 'form'>,
    options: { origin?: string | null } = {},
  ): Promise<ContactDeliveryPlan | null> {
    const { repo } = this.#ctx;
    const ref = job.form;
    const record = await repo.getContactForm(ref);
    if (!record.enabled) return null;
    let blog: BlogRecord | null = null;
    let actor: ActorRecord | null = null;
    if (ref.kind === 'blog') {
      blog = await repo.getBlog(ref.blogId);
      actor = blog ? await repo.getActor(blog.actorId) : null;
      if (!blog || !actor) return null;
    }
    const [site, destinations] = await Promise.all([
      repo.getSiteSettings(),
      this.#destinations(ref, record, blog),
    ]);
    const path = actor ? `/@${actor.handle}/contact` : '/contact';
    return {
      label: {
        form: ref,
        siteName: site.name,
        blogTitle: blog?.title ?? null,
        handle: actor?.handle ?? null,
        pageUrl: options.origin ? new URL(path, options.origin).toString() : null,
      },
      recipients: destinations.recipients,
      webhook:
        record.webhookUrl && destinations.webhookActive
          ? { url: record.webhookUrl, format: record.webhookFormat, secret: record.webhookSecret }
          : null,
    };
  }

  /**
   * Who would get a message now: the selected recipients still allowed (verified, active, owner /
   * admin), and whether the webhook's setter still manages the form.
   */
  async #destinations(
    ref: ContactFormRef,
    record: ContactFormRecord,
    blog: BlogRecord | null,
  ): Promise<{ candidates: ContactUser[]; recipients: ContactUser[]; webhookActive: boolean }> {
    const [candidates, webhookActive] = await Promise.all([
      this.#candidates(ref, blog),
      record.webhookUrl ? this.#managesForm(ref, record.webhookSetByUserId, blog) : false,
    ]);
    const selected = new Set(record.recipientUserIds);
    return { candidates, recipients: candidates.filter((u) => selected.has(u.id)), webhookActive };
  }

  /** Email recipients count only where email can really be sent. */
  #deliverable(d: { recipients: ContactUser[]; webhookActive: boolean }): boolean {
    return d.webhookActive || (d.recipients.length > 0 && this.#ctx.config.contactEmailAvailable);
  }

  /** Whether the user still manages the form: an active admin, or an owner / admin of the blog. */
  async #managesForm(
    ref: ContactFormRef,
    userId: Id | null,
    blog: BlogRecord | null,
  ): Promise<boolean> {
    if (!userId) return false;
    const { repo } = this.#ctx;
    const user = await repo.getUser(userId);
    if (!user || user.status !== 'active') return false;
    if (ref.kind === 'instance') return user.role === 'admin';
    const target = blog ?? (await repo.getBlog(ref.blogId));
    if (!target) return false;
    return (await getBlogAccess(repo, target, userId)).capabilities.has('manage');
  }

  async #authorize(principal: Principal, ref: ContactFormRef): Promise<BlogRecord | null> {
    const { repo } = this.#ctx;
    requireSessionPrincipal(principal, 'changing contact forms');
    if (ref.kind === 'instance') {
      await requireInstanceAdmin(repo, principal);
      return null;
    }
    const blog = await loadBlog(repo, ref.blogId);
    await requireBlogCapability(repo, blog, principal, 'manage');
    return blog;
  }

  /** Verified active admins, or the verified active owners / admins of the blog. */
  async #candidates(ref: ContactFormRef, blog: BlogRecord | null): Promise<ContactUser[]> {
    const { repo } = this.#ctx;
    if (ref.kind === 'instance') return repo.listAdminContactUsers();
    const target = blog ?? (await repo.getBlog(ref.blogId));
    const actor = target ? await repo.getActor(target.actorId) : null;
    if (!actor) return [];
    let ids: Id[];
    if (actor.kind === 'user') {
      ids = actor.userId ? [actor.userId] : [];
    } else {
      const members = await repo.listOrgMembers(actor.id);
      ids = members.filter((m) => m.role === 'owner' || m.role === 'admin').map((m) => m.userId);
    }
    return ids.length > 0 ? repo.getContactUsers(ids) : [];
  }

  async #settingsOf(
    ref: ContactFormRef,
    record: ContactFormRecord,
    blog: BlogRecord | null = null,
  ): Promise<ContactSettings> {
    const { repo, clock } = this.#ctx;
    const [destinations, todayCount] = await Promise.all([
      this.#destinations(ref, record, blog),
      repo.getContactDailyCount(contactFormKey(ref), clock.now().toISOString().slice(0, 10)),
    ]);
    const { candidates, recipients, webhookActive } = destinations;
    const deliverable = this.#deliverable(destinations);
    return {
      form: ref.kind,
      enabled: record.enabled,
      captchaConfigured: Boolean(this.captchaSiteKey),
      recipients,
      candidates,
      webhookUrl: record.webhookUrl,
      webhookFormat: record.webhookFormat,
      webhookSecretMasked: maskWebhookSecret(record.webhookSecret),
      webhookActive,
      deliverable,
      published: record.enabled && Boolean(this.captchaSiteKey) && deliverable,
      emailAvailable: this.#ctx.config.contactEmailAvailable,
      dailyLimit: CONTACT_DAILY_LIMIT,
      todayCount: Math.min(todayCount, CONTACT_DAILY_LIMIT),
      limitReachedToday: todayCount >= CONTACT_DAILY_LIMIT,
    };
  }
}
