import {
  CONTACT_SIGNATURE_HEADER,
  MAIBLOG_VERSION,
  contactEmail,
  CONTACT_DELIVERY_HEADER,
  contactWebhookPayload,
  signWebhookBody,
  validateWebhookUrl,
  type ContactDeliverJob,
  type ContactDeliveryPlan,
  type EmailPort,
  type Services,
} from '@m-ai-blog/core';

/** Webhook requests give up after this long. */
export const CONTACT_WEBHOOK_TIMEOUT_MS = 10_000;

/** Attempts per channel before a message is dropped (the first one included). */
export const CONTACT_MAX_ATTEMPTS = 5;

/** Delay before the next attempt: 1, 5, 15, 60 minutes. */
export const contactRetryDelaySeconds = (attempt: number): number =>
  [60, 300, 900, 3600][Math.min(attempt, 4) - 1] ?? 3600;

export interface ContactDeliveryDeps {
  mailer: EmailPort;
  fetch?: typeof fetch;
  /** This instance's origin, for the link to the form in the message. */
  origin?: string | null;
}

export interface ContactDeliveryOutcome {
  /** The form was turned off or its blog is gone: nothing was sent. */
  skipped: boolean;
  delivered: string[];
  failed: string[];
}

/**
 * Posts to a webhook: https only (checked again here), no redirects followed, 10 s timeout. A
 * generic webhook carries X-MAIblog-Signature when it has a secret; every format carries
 * X-MAIblog-Delivery (the message id, the same on retries) when one is given. Throws unless the answer is 2xx.
 */
export async function postContactWebhook(
  webhook: NonNullable<ContactDeliveryPlan['webhook']>,
  payload: Record<string, unknown>,
  options: { fetch?: typeof fetch; now?: Date; deliveryId?: string } = {},
): Promise<void> {
  const url = validateWebhookUrl(webhook.url);
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': `mAIblog/${MAIBLOG_VERSION} (contact form)`,
    ...(options.deliveryId && { [CONTACT_DELIVERY_HEADER]: options.deliveryId }),
  };
  if (webhook.format === 'generic' && webhook.secret) {
    const timestamp = Math.floor((options.now ?? new Date()).getTime() / 1000);
    headers[CONTACT_SIGNATURE_HEADER] = await signWebhookBody(webhook.secret, timestamp, body);
  }
  const res = await (options.fetch ?? fetch)(url.href, {
    method: 'POST',
    headers,
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(CONTACT_WEBHOOK_TIMEOUT_MS),
  });
  await res.body?.cancel();
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`webhook answered ${res.status}`);
  }
}

/**
 * Sends a queued contact message to every channel still pending (each recipient's email, the
 * webhook). Failures are returned, not thrown, so the caller retries only those. Nothing about the
 * message itself is logged.
 */
export async function deliverContact(
  services: Services,
  job: ContactDeliverJob,
  deps: ContactDeliveryDeps,
): Promise<ContactDeliveryOutcome> {
  const plan = await services.contact.planDelivery(job, { origin: deps.origin ?? null });
  if (!plan) return { skipped: true, delivered: [], failed: [] };
  const receivedAt = new Date(job.receivedAt);
  const channels = [
    ...plan.recipients.map((r) => `email:${r.id}`),
    ...(plan.webhook ? ['webhook'] : []),
  ];
  const pending = job.pending ? new Set(job.pending) : null;
  const delivered: string[] = [];
  const failed: string[] = [];
  const email = contactEmail(plan.label, job.message, receivedAt);
  for (const channel of channels) {
    if (pending && !pending.has(channel)) continue;
    try {
      if (channel === 'webhook') {
        const payload = contactWebhookPayload(
          plan.webhook!.format,
          plan.label,
          job.message,
          receivedAt,
          job.id,
        );
        await postContactWebhook(plan.webhook!, payload, { fetch: deps.fetch, deliveryId: job.id });
      } else {
        const recipient = plan.recipients.find((r) => `email:${r.id}` === channel)!;
        await deps.mailer.send({
          to: recipient.email,
          subject: email.subject,
          text: email.text,
          html: email.html,
          ...(email.replyTo && { replyTo: email.replyTo }),
        });
      }
      delivered.push(channel);
    } catch (error) {
      console.warn(
        'contact delivery failed',
        job.form.kind,
        channel === 'webhook' ? 'webhook' : 'email',
        // Only the webhook's own status line: mail errors may quote the recipient's address.
        channel === 'webhook' && error instanceof Error ? error.message : 'send failed',
      );
      failed.push(channel);
    }
  }
  return { skipped: false, delivered, failed };
}
