'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';

declare global {
  interface Window {
    turnstile?: {
      render(
        element: HTMLElement,
        options: {
          sitekey: string;
          action?: string;
          callback?: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
        },
      ): string;
      reset(widgetId?: string): void;
      remove(widgetId?: string): void;
    };
  }
}

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

// Same as packages/core CONTACT_LIMITS (kept here so this client file stays dependency-free).
const LIMITS = { name: 100, email: 254, subject: 200, body: 5000 };

const loadTurnstile = (): Promise<void> =>
  new Promise((resolve, reject) => {
    if (window.turnstile) return resolve();
    let script = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT_SRC}"]`);
    if (!script) {
      script = document.createElement('script');
      script.src = SCRIPT_SRC;
      script.async = true;
      document.head.appendChild(script);
    }
    script.addEventListener('load', () => resolve(), { once: true });
    script.addEventListener('error', () => reject(new Error('turnstile')), { once: true });
  });

const ERRORS: Record<string, string> = {
  captcha_failed: '確認 (Turnstile) に失敗しました。もう一度お試しください。',
  contact_daily_limit: 'このフォームは今日の受付件数の上限に達しました。明日以降にお試しください。',
  contact_burst_limit: '短い時間に送信が続いています。1 分ほど待ってからお試しください。',
};

/** Public contact form with a Turnstile widget; posts JSON to the API. */
export function ContactForm({ action, siteKey }: { action: string; siteKey: string }) {
  const widget = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const [token, setToken] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadTurnstile()
      .then(() => {
        if (cancelled || !widget.current || !window.turnstile) return;
        widgetId.current = window.turnstile.render(widget.current, {
          sitekey: siteKey,
          action: 'contact',
          callback: (value) => setToken(value),
          'expired-callback': () => setToken(''),
          'error-callback': () => setToken(''),
        });
      })
      .catch(() =>
        setError('確認 (Turnstile) を読み込めませんでした。ページを再読み込みしてください。'),
      );
    return () => {
      cancelled = true;
      if (widgetId.current) window.turnstile?.remove(widgetId.current);
    };
  }, [siteKey]);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const field = (name: string) => {
      const value = data.get(name);
      return typeof value === 'string' ? value : '';
    };
    setState('sending');
    setError(null);
    try {
      const res = await fetch(action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          name: field('name'),
          email: field('email') || null,
          subject: field('subject'),
          body: field('body'),
          website: field('website'),
          turnstileToken: token,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          message?: string;
          details?: { reason?: string; field?: string };
        } | null;
        const reason = body?.details?.reason;
        throw new Error(
          (reason && ERRORS[reason]) ||
            (res.status === 404
              ? 'このフォームは現在受け付けていません。'
              : '送信できませんでした。入力内容を確かめてください。'),
        );
      }
      setState('sent');
    } catch (err) {
      setError((err as Error).message);
      setState('idle');
      setToken('');
      if (widgetId.current) window.turnstile?.reset(widgetId.current);
    }
  };

  if (state === 'sent') {
    return (
      <p className="notice" role="status">
        送信しました。返信が必要な場合は、受け取った人から連絡があります
        (メールアドレスを入力した場合のみ)。
      </p>
    );
  }

  return (
    <form className="form contact-form" onSubmit={(e) => void submit(e)}>
      <label>
        お名前 <span className="muted small">(必須)</span>
        <input name="name" required maxLength={LIMITS.name} autoComplete="name" />
      </label>
      <label>
        メールアドレス <span className="muted small">(任意・返信が必要な場合)</span>
        <input name="email" type="email" maxLength={LIMITS.email} autoComplete="email" />
      </label>
      <label>
        件名 <span className="muted small">(必須)</span>
        <input name="subject" required maxLength={LIMITS.subject} />
      </label>
      <label>
        内容 <span className="muted small">(必須・{LIMITS.body} 文字まで)</span>
        <textarea name="body" required rows={10} maxLength={LIMITS.body} />
      </label>
      {/* Honeypot: hidden from people and assistive technology. */}
      <div className="contact-hp" aria-hidden="true">
        <label>
          Website
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <div ref={widget} className="contact-turnstile" />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="button primary" disabled={!token || state === 'sending'}>
          {state === 'sending' ? '送信中…' : '送信する'}
        </button>
      </div>
    </form>
  );
}
