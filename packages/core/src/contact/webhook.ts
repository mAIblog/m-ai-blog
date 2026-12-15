import { DomainError } from '../errors.ts';
import {
  contactFormTitle,
  singleLine,
  type ContactFormLabel,
  type ContactMessage,
} from './message.ts';
import type { ContactWebhookFormat } from './repository.ts';

export const MAX_WEBHOOK_URL_LENGTH = 2048;

/** Signature header of generic webhooks: `t=<unix seconds>,v1=<hex HMAC-SHA256>`. */
export const CONTACT_SIGNATURE_HEADER = 'X-MAIblog-Signature';

const refuse = (message: string) =>
  new DomainError('validation', message, { field: 'webhookUrl', reason: 'webhook_url_refused' });

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

const parseIpv4 = (host: string): number[] | null => {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const bytes = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : Number.NaN));
  return bytes.every((b) => Number.isInteger(b) && b >= 0 && b <= 255) ? bytes : null;
};

/** Loopback, private, link-local, shared, documentation, benchmark, multicast and reserved. */
const isNonPublicIpv4 = ([a, b, c]: number[]): boolean =>
  a === 0 ||
  a === 10 ||
  a === 127 ||
  (a === 100 && b! >= 64 && b! <= 127) ||
  (a === 169 && b === 254) ||
  (a === 172 && b! >= 16 && b! <= 31) ||
  (a === 192 && b === 0 && (c === 0 || c === 2)) ||
  (a === 192 && b === 168) ||
  (a === 198 && (b === 18 || b === 19)) ||
  (a === 198 && b === 51 && c === 100) ||
  (a === 203 && b === 0 && c === 113) ||
  a! >= 224;

/**
 * Only global unicast IPv6 (2000::/3) outside documentation (2001:db8::/32), Teredo (2001::/32)
 * and 6to4 (2002::/16) is public. Everything else (::1, ::, fc00::/7, fe80::/10, ff00::/8,
 * IPv4-mapped ::ffff:0:0/96, NAT64 64:ff9b::/96 ...) is refused.
 */
const isNonPublicIpv6 = (literal: string): boolean => {
  const first = literal.split(':')[0] ?? '';
  if (!first) return true;
  const head = Number.parseInt(first, 16);
  if (!Number.isFinite(head) || head < 0x2000 || head > 0x3fff) return true;
  const second = Number.parseInt(literal.split(':')[1] || '0', 16);
  if (head === 0x2001 && (second === 0x0db8 || second === 0)) return true;
  return head === 0x2002;
};

/**
 * Checks a webhook URL a manager entered: https only, no credentials, and not a name or IP
 * literal of the local network (localhost, private / loopback / link-local ranges and the like).
 * Names are not resolved here: on Workers outbound fetch cannot reach private addresses anyway.
 */
export function validateWebhookUrl(raw: string): URL {
  const value = raw.trim();
  if (!value) throw refuse('webhook URL is empty');
  if (value.length > MAX_WEBHOOK_URL_LENGTH) throw refuse('webhook URL is too long');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw refuse('webhook URL is not a valid URL');
  }
  if (url.protocol !== 'https:') throw refuse('webhook URL must use https');
  if (url.username || url.password) throw refuse('webhook URL must not contain credentials');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) throw refuse('webhook URL has no host');
  if (host === 'localhost' || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw refuse('webhook URL must not point at a local host');
  }
  if (host.startsWith('[')) {
    if (isNonPublicIpv6(host.slice(1, -1))) {
      throw refuse('webhook URL must not point at a private or reserved address');
    }
  } else {
    // The URL parser already turned shorthand forms (127.1, 0x7f.1, 2130706433) into dotted quads.
    const v4 = parseIpv4(host);
    if (v4 && isNonPublicIpv4(v4)) {
      throw refuse('webhook URL must not point at a private or reserved address');
    }
    if (!v4 && !host.includes('.')) throw refuse('webhook URL must use a public host name');
  }
  return url;
}

/** Host shown in audit logs and settings (the full URL may carry a token, e.g. Slack / Discord). */
export const webhookHostOf = (url: string | null): string | null => {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

const toHex = (bytes: ArrayBuffer | Uint8Array): string =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** A new HMAC key for generic webhooks (shown to the manager once). */
export const generateWebhookSecret = (): string =>
  `whsec_${toHex(crypto.getRandomValues(new Uint8Array(32)))}`;

/** "whsec_…" with everything but the last 4 characters hidden. */
export const maskWebhookSecret = (secret: string | null): string | null =>
  secret ? `whsec_••••••••${secret.slice(-4)}` : null;

/**
 * Value of the X-MAIblog-Signature header: `t=<unix seconds>,v1=<hex>`, where hex is
 * HMAC-SHA256(secret, `<t>.<raw body>`). Receivers recompute it and compare in constant time,
 * and should reject timestamps older than a few minutes.
 */
export async function signWebhookBody(
  secret: string,
  timestamp: number,
  body: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${timestamp}.${body}`),
  );
  return `t=${timestamp},v1=${toHex(mac)}`;
}

// Slack treats <, > and & as control characters (<!channel>, <@U123>, links).
const slackEscape = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Discord Markdown: masked links [text](url), <url>, emphasis, code, spoilers, headings, quotes.
// Escaping every marker keeps visitor text literal, so it cannot dress up a link.
const discordEscape = (value: string): string =>
  value.replace(/[\\*_~`|#[\]()<>-]/g, (c) => `\\${c}`);

/** Header with the message id (the same on retries), for receivers to drop duplicates. */
export const CONTACT_DELIVERY_HEADER = 'X-MAIblog-Delivery';

const DISCORD_MAX = 2000;
const SLACK_MAX = 39_000;

const truncate = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

/** JSON body of a webhook in the chosen format. */
export function contactWebhookPayload(
  format: ContactWebhookFormat,
  label: ContactFormLabel,
  message: ContactMessage,
  receivedAt: Date,
  id: string,
): Record<string, unknown> {
  if (format === 'generic') {
    return {
      id,
      type: 'contact.message',
      form: {
        kind: label.form.kind,
        ...(label.form.kind === 'blog' && {
          blogId: label.form.blogId,
          handle: label.handle,
          title: label.blogTitle,
        }),
        url: label.pageUrl,
      },
      site: { name: label.siteName },
      message: {
        name: message.name,
        email: message.email,
        emailVerified: false,
        subject: message.subject,
        body: message.body,
      },
      receivedAt: receivedAt.toISOString(),
    };
  }
  const esc = format === 'discord' ? discordEscape : (value: string) => value;
  const email = message.email ? `${esc(message.email)} (未確認)` : '(入力なし)';
  const lines = [
    `${esc(contactFormTitle(label))}フォームからのメッセージ`,
    `名前: ${esc(singleLine(message.name))}`,
    `メールアドレス: ${email}`,
    `件名: ${esc(singleLine(message.subject))}`,
    '',
  ];
  if (format === 'slack') {
    const text = truncate(slackEscape([...lines, message.body].join('\n')), SLACK_MAX);
    return { text, unfurl_links: false, unfurl_media: false };
  }
  // Discord: no mentions (@everyone, roles, users) whatever the message says.
  const content = truncate([...lines, esc(message.body)].join('\n'), DISCORD_MAX);
  return { content, allowed_mentions: { parse: [] } };
}
