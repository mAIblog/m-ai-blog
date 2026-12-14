'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { authClient } from '../lib/auth-client';

type Mode = 'login' | 'signup';

/** Only same-origin absolute paths are allowed as a post-login destination (blocks //evil.example and scheme URLs). */
export function safeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  return raw;
}

export function AuthForm({ mode }: { mode: Mode }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [githubEnabled, setGithubEnabled] = useState(false);
  const { data: session } = authClient.useSession();

  useEffect(() => {
    fetch('/api/auth-config')
      .then((res) => res.json() as Promise<{ github: boolean }>)
      .then((config) => setGithubEnabled(config.github))
      .catch(() => setGithubEnabled(false));
  }, []);

  if (session) {
    return (
      <div className="card">
        <p>{session.user.name} としてログイン中です。</p>
        <button type="button" onClick={() => void authClient.signOut()}>
          ログアウト
        </button>
      </div>
    );
  }

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string): string => {
      const value = form.get(name);
      return typeof value === 'string' ? value : '';
    };
    const email = field('email');
    const password = field('password');
    setPending(true);
    setError(null);
    const result =
      mode === 'signup'
        ? await authClient.signUp.email({ email, password, name: field('name') })
        : await authClient.signIn.email({ email, password });
    setPending(false);
    if (result.error) {
      setError(result.error.message ?? '失敗しました');
      return;
    }
    window.location.href = safeNextPath(new URLSearchParams(window.location.search).get('next'));
  };

  return (
    <div className="card">
      <form onSubmit={onSubmit} className="auth-form">
        {mode === 'signup' && (
          <label>
            表示名
            <input name="name" required autoComplete="nickname" />
          </label>
        )}
        <label>
          メールアドレス
          <input name="email" type="email" required autoComplete="email" />
        </label>
        <label>
          パスワード
          <input
            name="password"
            type="password"
            required
            minLength={8}
            autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
          />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" disabled={pending}>
          {mode === 'signup' ? '登録する' : 'ログイン'}
        </button>
      </form>
      {githubEnabled && (
        <button
          type="button"
          onClick={() => void authClient.signIn.social({ provider: 'github', callbackURL: '/' })}
        >
          GitHub で続ける
        </button>
      )}
    </div>
  );
}
