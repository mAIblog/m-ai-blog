'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { authClient, authErrorText, fetchAuthConfig, type AuthConfig } from '../lib/auth-client';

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

type BootstrapState = 'done' | 'open' | 'token' | 'locked';

const SIGNUP_ERRORS: Record<string, string> = {
  BOOTSTRAP_REQUIRED:
    'まだ管理者が作成されていません。最初の登録には初期管理者トークンが必要です。',
  INVITE_INVALID: '招待リンクが無効か、期限切れか、すでに使われています。',
  INVITE_REQUIRED: 'このサイトは招待制です。招待リンクから登録してください。',
  REGISTRATION_CLOSED: 'このサイトでは現在、新規登録を受け付けていません。',
};

const BOOTSTRAP_LOCKED =
  'まだ管理者が作成されていません。運営者がサーバーに BOOTSTRAP_TOKEN を設定するまで登録できません。';

/** Hands the bootstrap token to the auth endpoints (HttpOnly cookie) right before signing up. */
async function claimBootstrap(state: BootstrapState | null, token: string): Promise<string | null> {
  if (state === 'locked') return BOOTSTRAP_LOCKED;
  if (state !== 'token') return null;
  if (!token.trim()) return '初期管理者トークンを入力してください。';
  const res = await fetch('/api/bootstrap/claim', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: token.trim() }),
  });
  if (res.ok || res.status === 410) return null;
  return '初期管理者トークンが違います。';
}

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
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [registrationMode, setRegistrationMode] = useState<string | null>(null);
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [bootstrap, setBootstrap] = useState<BootstrapState | null>(null);
  // Read once from ?bootstrap=; the field only renders after /api/registration answers, so the
  // server render (no window) and hydration agree.
  const [bootstrapToken, setBootstrapToken] = useState(() =>
    typeof window === 'undefined'
      ? ''
      : (new URLSearchParams(window.location.search).get('bootstrap') ?? ''),
  );
  const { data: session } = authClient.useSession();

  useEffect(() => {
    fetchAuthConfig()
      .then(setConfig)
      .catch(() => setConfig(null));
    if (mode !== 'signup') return;
    fetch('/api/registration')
      .then((res) => res.json() as Promise<{ mode: string; bootstrap?: BootstrapState }>)
      .then((r) => {
        setRegistrationMode(r.mode);
        setBootstrap(r.bootstrap ?? null);
      })
      .catch(() => setRegistrationMode(null));
    const params = new URLSearchParams(window.location.search);
    if (params.has('bootstrap')) {
      // Keep the secret out of the address bar, history and Referer.
      params.delete('bootstrap');
      const query = params.toString();
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${query ? `?${query}` : ''}`,
      );
    }
    const token = params.get('invite');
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
      const problem =
        (await claimBootstrap(bootstrap, bootstrapToken)) ?? (await claimInvite(invite));
      if (problem) {
        setPending(false);
        setError(problem);
        return;
      }
    }
    const result =
      mode === 'signup'
        ? await authClient.signUp.email({
            email,
            password,
            name: field('name'),
            // Where the address-verification link lands.
            callbackURL: '/account?verified=1',
          })
        : await authClient.signIn.email({ email, password });
    setPending(false);
    if (result.error) {
      setError(
        (result.error.code && SIGNUP_ERRORS[result.error.code]) || authErrorText(result.error),
      );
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
      {mode === 'signup' && bootstrap === 'token' && (
        <p className="notice">
          まだ管理者が作成されていません。最初に登録するアカウントが管理者になります。運営者が設定した初期管理者トークン
          (BOOTSTRAP_TOKEN) を入力してください。
        </p>
      )}
      {mode === 'signup' && bootstrap === 'locked' && <p className="error">{BOOTSTRAP_LOCKED}</p>}
      {mode === 'signup' &&
        bootstrap !== 'token' &&
        bootstrap !== 'locked' &&
        !invite?.valid &&
        registrationMode === 'invite' && (
          <p className="muted">このサイトは招待制です。招待リンクから登録してください。</p>
        )}
      {mode === 'signup' && bootstrap === 'done' && registrationMode === 'approval' && (
        <p className="muted">登録後、管理者の承認を受けると使えるようになります。</p>
      )}
      <form onSubmit={onSubmit} className="auth-form">
        {mode === 'signup' && bootstrap === 'token' && (
          <label>
            初期管理者トークン
            <input
              name="bootstrap"
              type="password"
              required
              autoComplete="off"
              spellCheck={false}
              value={bootstrapToken}
              onChange={(event) => setBootstrapToken(event.currentTarget.value)}
            />
          </label>
        )}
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
        {mode === 'login' && (
          <p className="small">
            <a href="/forgot-password">パスワードを忘れた場合</a>
          </p>
        )}
        {mode === 'signup' && (
          <p className="muted small">
            登録後、メールアドレスの確認メールを送ります。確認が済むまでも使えますが、記事の公開承認と招待の発行はできません。
          </p>
        )}
      </form>
      {mode === 'login' && config?.passkey && (
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            void (async () => {
              setError(null);
              const result = await authClient.signIn.passkey();
              if (result?.error) {
                setError(authErrorText(result.error, 'パスキーでログインできませんでした。'));
                return;
              }
              window.location.href = safeNextPath(
                new URLSearchParams(window.location.search).get('next'),
              );
            })()
          }
        >
          パスキーでログイン
        </button>
      )}
      {config?.github && (
        <button
          type="button"
          onClick={() =>
            void (async () => {
              if (mode === 'signup') {
                const problem =
                  (await claimBootstrap(bootstrap, bootstrapToken)) ?? (await claimInvite(invite));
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
          {mode === 'signup' ? 'GitHub で登録' : 'GitHub でログイン'}
        </button>
      )}
    </div>
  );
}
