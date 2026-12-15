import type { InstanceRole } from '../domain.ts';

/** Subject and bodies of one message; the recipient is added by the caller. */
export interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

const BRAND = 'mAIblog';

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (ch) =>
    ch === '&'
      ? '&amp;'
      : ch === '<'
        ? '&lt;'
        : ch === '>'
          ? '&gt;'
          : ch === '"'
            ? '&quot;'
            : '&#39;',
  );

interface Layout {
  /** Japanese subject; the English one follows after " / ". */
  subject: [ja: string, en: string];
  /** Paragraphs before the button (Japanese first, then English). */
  intro: string[];
  action: { label: [ja: string, en: string]; url: string };
  /** Paragraphs after the button. */
  outro: string[];
  /** Where the message comes from (site origin), shown in the footer. */
  origin: string;
}

const render = (layout: Layout): EmailContent => {
  const subject = `[${BRAND}] ${layout.subject[0]} / ${layout.subject[1]}`;
  const footer = `${BRAND} — ${layout.origin}`;
  const text = [
    ...layout.intro,
    '',
    `${layout.action.label[0]} / ${layout.action.label[1]}:`,
    layout.action.url,
    '',
    ...layout.outro,
    '',
    '-- ',
    footer,
  ]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  const paragraph = (p: string) =>
    p ? `<p style="margin:0 0 12px;line-height:1.6">${escapeHtml(p)}</p>` : '';
  const url = escapeHtml(layout.action.url);
  const html = [
    '<!doctype html>',
    '<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
    `<title>${escapeHtml(subject)}</title></head>`,
    '<body style="margin:0;padding:24px;background:#efeeeb;color:#1f2023;font-family:system-ui,sans-serif">',
    '<div style="max-width:560px;margin:0 auto;background:#fff;padding:24px;border-radius:8px">',
    `<p style="margin:0 0 16px;font-weight:700;letter-spacing:.02em">${BRAND}</p>`,
    ...layout.intro.map(paragraph),
    `<p style="margin:20px 0"><a href="${url}" style="display:inline-block;padding:10px 18px;background:#1f2023;color:#fff;text-decoration:none;border-radius:6px">${escapeHtml(layout.action.label[0])} / ${escapeHtml(layout.action.label[1])}</a></p>`,
    `<p style="margin:0 0 12px;font-size:13px;color:#555;word-break:break-all">${url}</p>`,
    ...layout.outro.map(paragraph),
    `<p style="margin:24px 0 0;font-size:12px;color:#777">${escapeHtml(footer)}</p>`,
    '</div></body></html>',
  ].join('');
  return { subject, text, html };
};

// Auth emails do not quote the account's display name: whoever signs up chooses it, and it
// would otherwise put attacker-written text into mail sent to someone else's address.
const GREETING_JA = 'mAIblog からのお知らせです。';
const GREETING_EN = 'This is a message from mAIblog.';

const IGNORE_JA = '心当たりがない場合は、このメールを無視してください。';
const IGNORE_EN = "If you didn't request this, you can ignore this email.";

export function resetPasswordEmail(input: {
  url: string;
  origin: string;
  expiresInMinutes: number;
}): EmailContent {
  return render({
    subject: ['パスワードの再設定', 'Reset your password'],
    intro: [
      GREETING_JA,
      GREETING_EN,
      `パスワードの再設定を受け付けました。${input.expiresInMinutes} 分以内に下のリンクから新しいパスワードを設定してください。`,
      `We received a request to reset your password. Use the link below within ${input.expiresInMinutes} minutes.`,
    ],
    action: { label: ['パスワードを再設定する', 'Reset password'], url: input.url },
    outro: [IGNORE_JA, IGNORE_EN],
    origin: input.origin,
  });
}

export function verifyEmailEmail(input: { url: string; origin: string }): EmailContent {
  return render({
    subject: ['メールアドレスの確認', 'Verify your email address'],
    intro: [
      GREETING_JA,
      GREETING_EN,
      'このメールアドレスで mAIblog のアカウントが登録されました。あなたの登録であれば、下のリンクを開いてアドレスを確認してください。確認が済むとログインできるようになります。',
      'An mAIblog account was registered with this email address. If it was you, open the link below to confirm the address; you can sign in once it is confirmed.',
    ],
    action: { label: ['メールアドレスを確認する', 'Verify email'], url: input.url },
    outro: [
      'この登録に心当たりがなければ、このメールは無視してください (アカウントは有効になりません)。リンクは開かないでください。',
      "If you did not register, ignore this email (the account will not be activated). Please don't open the link.",
    ],
    origin: input.origin,
  });
}

/** Sent to the current address when the user asks to switch to `newEmail`. */
export function changeEmailConfirmationEmail(input: {
  newEmail: string;
  url: string;
  origin: string;
}): EmailContent {
  return render({
    subject: ['メールアドレス変更の確認', 'Confirm your email change'],
    intro: [
      GREETING_JA,
      GREETING_EN,
      `アカウントのメールアドレスを ${input.newEmail} に変更する申請を受け付けました。この変更を承認する場合は下のリンクを開いてください。続けて新しいアドレスに確認メールが届きます。`,
      `We received a request to change your account email to ${input.newEmail}. Open the link below to approve it; a confirmation will then be sent to the new address.`,
    ],
    action: { label: ['変更を承認する', 'Approve change'], url: input.url },
    outro: [
      '心当たりがない場合はリンクを開かず、パスワードを変更してください。',
      "If you didn't request this, don't open the link and change your password.",
    ],
    origin: input.origin,
  });
}

/** Re-authentication by email before the account is deleted (design §3.1). */
export function accountDeletionEmail(input: {
  url: string;
  origin: string;
  expiresInMinutes: number;
}): EmailContent {
  return render({
    subject: ['アカウント削除の確認', 'Confirm account deletion'],
    intro: [
      GREETING_JA,
      GREETING_EN,
      `アカウントの削除を始めるための確認です。${input.expiresInMinutes} 分以内に下のリンクを開き、表示される画面で削除を確定してください。リンクを開いただけでは削除されません。`,
      `This confirms that you want to delete your account. Open the link below within ${input.expiresInMinutes} minutes and confirm the deletion on the page it opens. Opening the link alone deletes nothing.`,
    ],
    action: { label: ['削除の確認に進む', 'Continue to deletion'], url: input.url },
    outro: [
      '心当たりがない場合はリンクを開かず、パスワードを変更してください。',
      "If you didn't request this, don't open the link and change your password.",
    ],
    origin: input.origin,
  });
}

export function inviteEmail(input: {
  siteName: string;
  inviterName: string;
  url: string;
  origin: string;
  role: InstanceRole;
  expiresAt: Date;
}): EmailContent {
  const expires = input.expiresAt.toISOString().replace('T', ' ').slice(0, 16);
  const roleJa = input.role === 'admin' ? '管理者' : 'メンバー';
  const roleEn = input.role === 'admin' ? 'an administrator' : 'a member';
  return render({
    subject: [`${input.siteName} への招待`, `You're invited to ${input.siteName}`],
    intro: [
      `${input.inviterName} さんが、あなたを ${input.siteName} (${input.origin}) に${roleJa}として招待しました。下のリンクから登録してください。`,
      `${input.inviterName} invited you to join ${input.siteName} (${input.origin}) as ${roleEn}. Sign up with the link below.`,
    ],
    action: { label: ['招待を受けて登録する', 'Accept invitation'], url: input.url },
    outro: [
      `このリンクの有効期限は ${expires} (UTC) です。`,
      `This link expires at ${expires} UTC.`,
      IGNORE_JA.replace('無視してください', '無視してかまいません'),
      "If you weren't expecting this, you can ignore it.",
    ],
    origin: input.origin,
  });
}
