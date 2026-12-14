'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { authClient } from '../lib/auth-client';

type Mode = 'login' | 'signup';

/** Only same-origin absolute paths are allowed as a post-login destination (blocks //evil.example and scheme URLs). */
export function safeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  return raw;
}

interface InviteInfo {
  token: string;
  valid: boolean;
  reason?: string;
  email: string | null;
}

const INVITE_PROBLEMS: Record<string, string> = {
  not_found: '招待リンクが見つかりません。',
  expired: '招待リンクの有効期限が切れています。',
  revoked: '招待リンクは取り消されています。',
  used_up: '招待リンクはすでに使われています。',
};

/** Hands the invite token to the auth endpoints (HttpOnly cookie) right before signing up. */
async function claimInvite(invite: InviteInfo | null): Promise<string | null> {
  if (!invite?.valid) return null;
  const res = await fetch(`/api/invites/${encodeURIComponent(invite.token)}/claim`, {
    method: 'POST',
    credentials: 'same-origin',
  });
  return res.ok ? null : '招待リンクを使えませんでした。';
}

export function AuthForm({ mode }: { mode: Mode }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [githubEnabled, setGithubEnabled] = useState(false);
  const [registrationMode, setRegistrationMode] = useState<string | null>(null);
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const { data: session } = authClient.useSession();

  useEffect(() => {
    fetch('/api/auth-config')
      .then((res) => res.json() as Promise<{ github: boolean }>)
      .then((config) => setGithubEnabled(config.github))
      .catch(() => setGithubEnabled(false));
    if (mode !== 'signup') return;
    fetch('/api/registration')
      .then((res) => res.json() as Promise<{ mode: string }>)
      .then((r) => setRegistrationMode(r.mode))
      .catch(() => setRegistrationMode(null));
    const token = new URLSearchParams(window.location.search).get('invite');
    if (token) {
      fetch(`/api/invites/${encodeURIComponent(token)}`)
        .then((res) => res.json() as Promise<Omit<InviteInfo, 'token'>>)
        .then((info) => setInvite({ ...info, token }))
        .catch(() => setInvite({ token, valid: false, reason: 'not_found', email: null }));
    }
  }, [mode]);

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
    if (mode === 'signup') {
      const problem = await claimInvite(invite);
      if (problem) {
        setPending(false);
        setError(problem);
        return;
      }
    }
    const result =
      mode === 'signup'
        ? await authClient.signUp.email({ email, password, name: field('name') })
        : await authClient.signIn.email({ email, password });
    setPending(false);
    if (result.error) {
      setError(result.error.message ?? '失敗しました');
      return;
    }
    window.location.href =
      mode === 'signup'
        ? '/dashboard'
        : safeNextPath(new URLSearchParams(window.location.search).get('next'));
  };

  return (
    <div className="card">
      {mode === 'signup' && invite && (
        <p className={invite.valid ? 'notice' : 'error'}>
          {invite.valid
            ? `招待リンクで登録します${invite.email ? ` (${invite.email} 専用)` : ''}。`
            : (INVITE_PROBLEMS[invite.reason ?? 'not_found'] ?? INVITE_PROBLEMS.not_found)}
        </p>
      )}
      {mode === 'signup' && !invite?.valid && registrationMode === 'invite' && (
        <p className="muted">このサイトは招待制です。招待リンクから登録してください。</p>
      )}
      {mode === 'signup' && registrationMode === 'approval' && (
        <p className="muted">登録後、管理者の承認を受けると使えるようになります。</p>
      )}
      <form onSubmit={onSubmit} className="auth-form">
        {mode === 'signup' && (
          <label>
            表示名
            <input name="name" required autoComplete="nickname" />
          </label>
        )}
        <label>
          メールアドレス
          <input
            name="email"
            type="email"
            required
            autoComplete="email"
            defaultValue={invite?.valid && invite.email ? invite.email : undefined}
            key={invite?.email ?? 'email'}
          />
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
          onClick={() =>
            void (async () => {
              if (mode === 'signup') {
                const problem = await claimInvite(invite);
                if (problem) {
                  setError(problem);
                  return;
                }
              }
              await authClient.signIn.social({
                provider: 'github',
                callbackURL: mode === 'signup' ? '/dashboard' : '/',
              });
            })()
          }
        >
          GitHub で続ける
        </button>
      )}
    </div>
  );
}
