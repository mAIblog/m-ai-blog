import type { Id } from '../domain.ts';

/** Body formats a contact webhook can send. */
export type ContactWebhookFormat = 'generic' | 'slack' | 'discord';

export const CONTACT_WEBHOOK_FORMATS: readonly ContactWebhookFormat[] = [
  'generic',
  'slack',
  'discord',
];

/** Which contact form: the instance operator's (/contact) or a blog's (/@handle/contact). */
export type ContactFormRef = { kind: 'instance' } | { kind: 'blog'; blogId: Id };

/** Key of the daily counter: 'instance' or the blog id. */
export const contactFormKey = (form: ContactFormRef): string =>
  form.kind === 'instance' ? 'instance' : form.blogId;

export interface ContactFormRecord {
  enabled: boolean;
  /** Users who get the message by email (verified admins / blog owners, checked at delivery). */
  recipientUserIds: Id[];
  webhookUrl: string | null;
  webhookFormat: ContactWebhookFormat;
  /** HMAC key of generic webhooks; never logged or shown again after it is created. */
  webhookSecret: string | null;
  /**
   * Who set the webhook URL. The webhook is only used while that user still manages the form
   * (an active instance admin, or an owner / admin of the blog).
   */
  webhookSetByUserId: Id | null;
}

/** A user a contact form may deliver to: active, with a verified address. */
export interface ContactUser {
  id: Id;
  name: string;
  email: string;
}

/** Persistence of contact form settings and their daily counters. */
export interface ContactRepository {
  /** The form's settings; a blog without a row gets the defaults (off). */
  getContactForm(form: ContactFormRef): Promise<ContactFormRecord>;
  saveContactForm(
    form: ContactFormRef,
    patch: Partial<ContactFormRecord>,
    updatedByUserId: Id,
  ): Promise<ContactFormRecord>;
  /**
   * Counts one accepted message of the form on the UTC day `day` (YYYY-MM-DD) and returns the
   * count of that day (another day starts over at 1). One atomic upsert, so parallel requests each
   * get a distinct count and cannot all pass the limit.
   */
  hitContactDailyCount(formKey: string, day: string): Promise<number>;
  /** Messages counted on that UTC day (0 for another day). */
  getContactDailyCount(formKey: string, day: string): Promise<number>;
  /** Active instance admins whose address is verified. */
  listAdminContactUsers(): Promise<ContactUser[]>;
  /** The given users that are active and have a verified address. */
  getContactUsers(ids: Id[]): Promise<ContactUser[]>;
}
