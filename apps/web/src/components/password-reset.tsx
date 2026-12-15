'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { authClient, authErrorText, fetchAuthConfig } from '../lib/auth-client';

const formText = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
};

/** /forgot-password: asks for a reset link by email. */
export function ForgotPasswordForm() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [delivers, setDelivers] = useState(true);

  useEffect(() => {
    fetchAuthConfig()
      .then((config) => setDelivers(config.emailDelivery))
      .catch(() => undefined);
  }, []);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = new FormData(event.currentTarget).get('email');
    setPending(true);
    setError(null);
    const result = await authClient.requestPasswordReset({
      email: typeof email === 'string' ? email.trim() : '',
      redirectTo: '/reset-password',
    });
    setPending(false);
    if (result.error) {
      setError(authErrorText(result.error));
      return;
    }
    setSent(true);
  };

  if (sent) {
    return (
      <div className="card">
        <p className="notice" role="status">
          登録されているアドレスなら、パスワード再設定のリンクを送りました。1
          時間以内にメールのリンクを開いてください。
        </p>
        {!delivers && (
          <p className="muted small">
            このインスタンスはメールを送信しない設定です
            (ローカル開発など)。リンクはサーバーのログに出力されています。
          </p>
        )}
        <p className="small">
          <a href="/login">ログインに戻る</a>
        </p>
      </div>
    );
  }

  return (
    <div className="card">
      <form className="auth-form" onSubmit={onSubmit}>
        <label>
          メールアドレス
          <input name="email" type="email" required autoComplete="email" />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" disabled={pending}>
          再設定のリンクを送る
        </button>
      </form>
      <p className="small">
        <a href="/login">ログインに戻る</a>
      </p>
    </div>
  );
}

/** /reset-password?token=…: where the emailed link lands (Better Auth redirects here). */
export function ResetPasswordForm() {
  const [token, setToken] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);

  // The page is static: the token can only be read from the URL after hydration.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // Keep the token out of the history and Referer once read.
    window.history.replaceState(null, '', window.location.pathname);
    // oxlint-disable-next-line react/set-state-in-effect -- one-time read of the URL on mount
    setToken(params.get('token'));
    if (params.get('error')) {
      setLinkError('リンクが無効か、期限切れです。もう一度やり直してください。');
    }
    setReady(true);
  }, []);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = formText(form, 'password');
    if (password !== formText(form, 'confirm')) {
      setError('確認用のパスワードが一致しません。');
      return;
    }
    if (!token) return;
    setPending(true);
    setError(null);
    const result = await authClient.resetPassword({ newPassword: password, token });
    setPending(false);
    if (result.error) {
      setError(authErrorText(result.error));
      return;
    }
    setDone(true);
  };

  if (done) {
    return (
      <div className="card">
        <p className="notice" role="status">
          パスワードを再設定しました。ほかの端末のログインは解除されています。
        </p>
        <p>
          <a href="/login">新しいパスワードでログイン</a>
        </p>
      </div>
    );
  }

  if (ready && (linkError || !token)) {
    return (
      <div className="card">
        <p className="error">{linkError ?? 'リンクにトークンがありません。'}</p>
        <p className="small">
          <a href="/forgot-password">再設定のリンクをもう一度送る</a>
        </p>
      </div>
    );
  }

  return (
    <div className="card">
      <form className="auth-form" onSubmit={onSubmit}>
        <label>
          新しいパスワード
          <input
            name="password"
            type="password"
            required
            minLength={8}
            autoComplete="new-password"
          />
        </label>
        <label>
          新しいパスワード (確認)
          <input
            name="confirm"
            type="password"
            required
            minLength={8}
            autoComplete="new-password"
          />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" disabled={pending || !token}>
          パスワードを再設定する
        </button>
      </form>
    </div>
  );
}
