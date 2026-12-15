'use client';

import { useEffect, useState, type FormEvent } from 'react';
import type { ContactSettings, ContactWebhookFormat } from '@m-ai-blog/core';

type Variant = 'admin' | 'dash';

const CLASSES: Record<
  Variant,
  {
    form: string;
    check: string;
    actions: string;
    button: string;
    primary: string;
    muted: string;
    notice: string;
    error: string;
  }
> = {
  admin: {
    form: 'form',
    check: 'check',
    actions: 'actions',
    button: 'button',
    primary: 'button primary',
    muted: 'muted small',
    notice: 'notice',
    error: 'error',
  },
  dash: {
    form: 'dash-form',
    check: 'dash-check',
    actions: 'dash-row',
    button: '',
    primary: 'dash-primary',
    muted: 'dash-muted dash-small',
    notice: 'dash-notice',
    error: 'dash-error',
  },
};

const FORMAT_LABELS: Record<ContactWebhookFormat, string> = {
  generic: 'JSON (署名つき)',
  slack: 'Slack (Incoming Webhook)',
  discord: 'Discord (Webhook)',
};

const REASONS: Record<string, string> = {
  captcha_not_configured:
    'Turnstile のキー (TURNSTILE_SITE_KEY と TURNSTILE_SECRET_KEY) が設定されていないため、有効にできません。',
  no_delivery_method: '有効にするには、メールの送り先か Webhook を 1 つ以上設定してください。',
  recipient_not_allowed: '送り先に選べるのは、メールアドレスを確認済みのオーナー・管理者だけです。',
  webhook_url_refused:
    'Webhook の URL は https で、localhost やプライベートなアドレスではないものにしてください。',
  session_required: 'この設定は Web 画面からだけ変更できます。',
  email_unavailable:
    'このインスタンスはメールを送れない (EMAIL と MAIL_FROM が未設定) ため、メールの送り先を選んだまま有効にはできません。Webhook を使うか、送り先を外してください。',
};

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const res = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      message?: string;
      error?: string;
      details?: { reason?: unknown };
      issues?: { path: string; message: string }[];
    } | null;
    const reason = typeof body?.details?.reason === 'string' ? REASONS[body.details.reason] : null;
    const detail = body?.issues?.map((i) => `${i.path}: ${i.message}`).join(', ');
    throw new Error(
      reason ??
        [body?.message ?? body?.error ?? `HTTP ${res.status}`, detail].filter(Boolean).join(' — '),
    );
  }
  return (await res.json()) as T;
}

type Saved = ContactSettings & { webhookSecret?: string | null };

/**
 * Settings of a contact form: on / off, email recipients (chosen among verified owners / admins,
 * never typed in), and a webhook. Shared by the site settings and the blog dashboard.
 */
export function ContactSettingsForm({
  endpoint,
  publicPath,
  variant,
}: {
  /** /api/site/contact or /api/blogs/:id/contact */
  endpoint: string;
  /** The form's public page. */
  publicPath: string;
  variant: Variant;
}) {
  const cls = CLASSES[variant];
  const [settings, setSettings] = useState<Saved | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [recipients, setRecipients] = useState<string[]>([]);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookFormat, setWebhookFormat] = useState<ContactWebhookFormat>('generic');
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = (next: Saved) => {
    setSettings(next);
    setEnabled(next.enabled);
    setRecipients(next.recipients.map((r) => r.id));
    setWebhookUrl(next.webhookUrl ?? '');
    setWebhookFormat(next.webhookFormat);
    if (next.webhookSecret) setNewSecret(next.webhookSecret);
  };

  useEffect(() => {
    call<Saved>(endpoint).then(apply, (error: Error) =>
      setStatus({ kind: 'error', text: error.message }),
    );
  }, [endpoint]);

  if (!settings) {
    return status ? <p className={cls.error}>{status.text}</p> : <p className={cls.muted}>…</p>;
  }

  const save = async (e: FormEvent, extra: Record<string, unknown> = {}) => {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    setNewSecret(null);
    try {
      const next = await call<Saved>(endpoint, {
        method: 'PUT',
        body: JSON.stringify({
          enabled,
          recipientUserIds: recipients,
          webhookUrl: webhookUrl.trim() || null,
          webhookFormat,
          ...extra,
        }),
      });
      apply(next);
      setStatus({ kind: 'ok', text: '保存しました。' });
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const toggleRecipient = (id: string, on: boolean) =>
    setRecipients((prev) => (on ? [...new Set([...prev, id])] : prev.filter((r) => r !== id)));

  return (
    <form className={`${cls.form} contact-settings`} onSubmit={(e) => void save(e)}>
      {!settings.captchaConfigured && (
        <p className={cls.notice}>
          このインスタンスには Turnstile のキー (TURNSTILE_SITE_KEY と TURNSTILE_SECRET_KEY)
          が設定されていません。キーが設定されるまで、フォームは有効にできず公開もされません。
        </p>
      )}
      {settings.enabled && !settings.deliverable && (
        <p className={cls.notice} role="status">
          現在届く送り先がないため公開されていません。確認済みのメールの送り先を選ぶか
          (メールを送れるインスタンスのみ)、Webhook の URL を入力し直してください。
        </p>
      )}
      {settings.limitReachedToday && (
        <p className={cls.notice} role="status">
          本日上限到達: 今日 (UTC) はすでに {settings.dailyLimit}{' '}
          件を受け付けたため、日付が変わるまで新しいメッセージは受け付けません。
        </p>
      )}
      <label className={cls.check}>
        <input
          type="checkbox"
          checked={enabled}
          disabled={!settings.captchaConfigured && !enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        問い合わせフォームを公開する ({publicPath})
      </label>
      <fieldset>
        <legend>メールで受け取る人</legend>
        {!settings.emailAvailable && (
          <p className={cls.notice}>
            このインスタンスはメールを送れません (EMAIL と MAIL_FROM
            が未設定)。メールの送り先を選んだままではフォームを有効にできないので、Webhook
            を使ってください。
          </p>
        )}
        {settings.candidates.length === 0 ? (
          <p className={cls.muted}>
            選べる人がいません。メールアドレスを確認済みのオーナー・管理者だけを選べます。
          </p>
        ) : (
          settings.candidates.map((user) => (
            <label key={user.id} className={cls.check}>
              <input
                type="checkbox"
                checked={recipients.includes(user.id)}
                disabled={!settings.emailAvailable && !recipients.includes(user.id)}
                onChange={(e) => toggleRecipient(user.id, e.target.checked)}
              />
              {user.name} ({user.email})
            </label>
          ))
        )}
        <p className={cls.muted}>
          宛先は自由に入力できません
          (確認済みのアドレスを持つオーナー・管理者から選びます)。送信者が入力したメールアドレスは
          Reply-To に入り、未確認のアドレスとして本文に明記されます。
        </p>
      </fieldset>
      <fieldset>
        <legend>Webhook で受け取る</legend>
        <label>
          URL (https のみ)
          <input
            type="url"
            inputMode="url"
            placeholder="https://hooks.example.com/..."
            maxLength={2048}
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
          />
        </label>
        <label>
          形式
          <select
            value={webhookFormat}
            onChange={(e) => setWebhookFormat(e.target.value as ContactWebhookFormat)}
          >
            {(Object.keys(FORMAT_LABELS) as ContactWebhookFormat[]).map((format) => (
              <option key={format} value={format}>
                {FORMAT_LABELS[format]}
              </option>
            ))}
          </select>
        </label>
        {settings.webhookUrl && !settings.webhookActive && (
          <p className={cls.notice}>
            この Webhook は停止しています。設定した人がこのフォームの管理者 (オーナー・管理者)
            でなくなったか、利用停止・削除されたためです。使い続けるには、URL
            を消して保存してから入力し直してください。
          </p>
        )}
        {settings.webhookFormat === 'generic' && settings.webhookSecretMasked && (
          <p className={cls.muted}>
            署名の秘密鍵: <code>{settings.webhookSecretMasked}</code>
          </p>
        )}
        {newSecret && (
          <div className={cls.notice} role="status">
            <p>
              署名の秘密鍵を作りました。この画面を離れると二度と表示されないので、受け取る側に今すぐ設定してください。
            </p>
            <p>
              <code>{newSecret}</code>
            </p>
          </div>
        )}
        <p className={cls.muted}>
          JSON 形式では、本文の HMAC-SHA256 を{' '}
          <code>X-MAIblog-Signature: t=&lt;unix 秒&gt;,v1=&lt;hex&gt;</code> ヘッダで送ります
          (署名の対象は <code>&lt;t&gt;.&lt;本文&gt;</code>)。リダイレクトは追わず、10
          秒で打ち切ります。失敗したら時間をおいて再送します。どの形式でも
          <code>X-MAIblog-Delivery</code> ヘッダ (JSON では <code>id</code> も) にメッセージごとの
          ID が入り、再送でも同じなので重複を見分けられます。URL を変えると秘密鍵も作り直します。
        </p>
      </fieldset>
      <p className={cls.muted}>
        送られたメッセージはサーバーに保存せず、キューを通して届けたら消えます。1 日に受け付けるのは{' '}
        {settings.dailyLimit} 件まで (今日は {settings.todayCount} 件)
        です。設定の変更は監査ログに残ります (秘密鍵は残しません)。
      </p>
      <div className={cls.actions}>
        <button type="submit" className={cls.primary} disabled={busy}>
          保存
        </button>
        {settings.webhookFormat === 'generic' && settings.webhookSecretMasked && (
          <button
            type="button"
            className={cls.button}
            disabled={busy}
            onClick={(e) => {
              if (
                window.confirm(
                  '秘密鍵を作り直しますか? 今の鍵で検証している受け取り側は失敗するようになります。',
                )
              ) {
                void save(e, { regenerateWebhookSecret: true });
              }
            }}
          >
            秘密鍵を作り直す
          </button>
        )}
        {settings.published && (
          <a className={cls.button} href={publicPath} target="_blank" rel="noopener">
            公開ページを見る
          </a>
        )}
      </div>
      {status && (
        <p className={status.kind === 'error' ? cls.error : cls.notice} role="status">
          {status.text}
        </p>
      )}
    </form>
  );
}
