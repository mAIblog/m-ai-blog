import type { ContactFormRef } from './repository.ts';

/** Upper bounds (characters) of what a visitor may send. */
export const CONTACT_LIMITS = {
  name: 100,
  email: 254,
  subject: 200,
  body: 5000,
} as const;

/** Accepted messages per form per UTC day. */
export const CONTACT_DAILY_LIMIT = 50;

/** What a visitor sent, already normalized (see normalizeContactInput). */
export interface ContactMessage {
  name: string;
  /** As typed by the visitor: never verified. null when left empty. */
  email: string | null;
  subject: string;
  body: string;
}

/** What the delivery needs to label the message (resolved when it is delivered). */
export interface ContactFormLabel {
  form: ContactFormRef;
  siteName: string;
  /** Blog title and handle for a blog form. */
  blogTitle: string | null;
  handle: string | null;
  /** Absolute URL of the form page, when the instance knows its origin. */
  pageUrl: string | null;
}

// C0 / C1 controls, DEL and the Unicode line / paragraph separators (matching them is the point).
// oxlint-disable-next-line no-control-regex
const LINE_BREAKING = /[\x00-\x1f\x7f-\x9f\u{2028}\u{2029}]/gu;
// The same without tab and newline (allowed in the message body).
// oxlint-disable-next-line no-control-regex
const BODY_CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u{2028}\u{2029}]/gu;

/** One line of text safe for a mail header or a single-line field: no CR / LF or other controls. */
export const singleLine = (value: string): string =>
  value.replace(LINE_BREAKING, ' ').replace(/\s+/g, ' ').trim();

/** Multi-line text: newlines normalized to LF, other control characters removed. */
export const multiLine = (value: string): string =>
  value.replaceAll('\r\n', '\n').replaceAll('\r', '\n').replace(BODY_CONTROLS, '').trim();

// Deliberately strict: no spaces, quotes, angle brackets, commas or semicolons, so the value can
// go into Reply-To as it is.
const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]+$/;

export const isPlainEmailAddress = (value: string): boolean =>
  value.length <= CONTACT_LIMITS.email && EMAIL.test(value);

export type ContactInputIssue = 'name' | 'email' | 'subject' | 'body';

/**
 * Normalizes and checks a submission: single-line fields lose control characters, the body keeps
 * its newlines, and every field is held to CONTACT_LIMITS. Returns the first offending field.
 */
export function normalizeContactInput(input: {
  name: string;
  email?: string | null;
  subject: string;
  body: string;
}): { ok: true; message: ContactMessage } | { ok: false; field: ContactInputIssue } {
  const name = singleLine(input.name);
  const email = singleLine(input.email ?? '');
  const subject = singleLine(input.subject);
  const body = multiLine(input.body);
  if (!name || name.length > CONTACT_LIMITS.name) return { ok: false, field: 'name' };
  if (email && !isPlainEmailAddress(email)) return { ok: false, field: 'email' };
  if (!subject || subject.length > CONTACT_LIMITS.subject) return { ok: false, field: 'subject' };
  if (!body || body.length > CONTACT_LIMITS.body) return { ok: false, field: 'body' };
  return { ok: true, message: { name, email: email || null, subject, body } };
}

/** "…の運営者への問い合わせ" / "ブログ「…」への問い合わせ" */
export const contactFormTitle = (label: ContactFormLabel): string =>
  label.form.kind === 'instance'
    ? `${label.siteName} の運営者への問い合わせ`
    : `ブログ「${label.blogTitle ?? ''}」${label.handle ? ` (@${label.handle})` : ''} への問い合わせ`;

const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const MAX_SUBJECT = 250;

export interface ContactEmail {
  subject: string;
  text: string;
  html: string;
  /** The visitor's address, only when it is a plain address (it is still unverified). */
  replyTo: string | null;
}

const UNVERIFIED_NOTE = '未確認のアドレスです。送信者が入力したもので、本人のものとは限りません';

/** The email sent to each recipient. Header values never contain line breaks. */
export function contactEmail(
  label: ContactFormLabel,
  message: ContactMessage,
  receivedAt: Date,
): ContactEmail {
  const subject = singleLine(`[${label.siteName}] お問い合わせ: ${message.subject}`).slice(
    0,
    MAX_SUBJECT,
  );
  const replyTo = message.email && isPlainEmailAddress(message.email) ? message.email : null;
  const name = singleLine(message.name);
  const emailLine = message.email ? `${message.email} (${UNVERIFIED_NOTE})` : '(入力なし)';
  const replyNote = replyTo
    ? 'このメールに返信すると、上のアドレスに届きます。アドレスは確認されていないので、返信する前に内容を確かめてください。'
    : '送信者はメールアドレスを入力していません。';
  const title = contactFormTitle(label);
  const text = [
    `${title}フォームから、次のメッセージが届きました。`,
    '',
    `名前: ${name}`,
    `メールアドレス: ${emailLine}`,
    `件名: ${message.subject}`,
    `受信日時: ${receivedAt.toISOString()}`,
    ...(label.pageUrl ? [`フォーム: ${label.pageUrl}`] : []),
    '',
    '────────────────',
    message.body,
    '────────────────',
    '',
    replyNote,
    'このメッセージは mAIblog のサーバーには保存されていません。',
  ].join('\n');
  const html = [
    `<p>${escapeHtml(title)}フォームから、次のメッセージが届きました。</p>`,
    '<table>',
    `<tr><th align="left">名前</th><td>${escapeHtml(name)}</td></tr>`,
    `<tr><th align="left">メールアドレス</th><td>${escapeHtml(emailLine)}</td></tr>`,
    `<tr><th align="left">件名</th><td>${escapeHtml(message.subject)}</td></tr>`,
    `<tr><th align="left">受信日時</th><td>${escapeHtml(receivedAt.toISOString())}</td></tr>`,
    '</table>',
    `<pre style="white-space: pre-wrap; font-family: inherit;">${escapeHtml(message.body)}</pre>`,
    `<p>${escapeHtml(replyNote)}</p>`,
    '<p>このメッセージは mAIblog のサーバーには保存されていません。</p>',
  ].join('\n');
  return { subject, text, html, replyTo };
}
