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

/**
 * What the sign-up page shows. On an invite-only site (once the first admin exists) the form
 * appears only for a valid invite link; everyone else gets the notice alone. 'checking' while the
 * registration mode or the invite is still being looked up, so the form does not flash.
 * The server rejects sign-ups without an invite either way (INVITE_REQUIRED).
 */
export function signupView(state: {
  registrationMode: string | null;
  bootstrap: BootstrapState | null;
  inviteToken: string | null;
  invite: { valid: boolean } | null;
}): 'form' | 'invite-only' | 'checking' {
  const { registrationMode, bootstrap, inviteToken, invite } = state;
  if (registrationMode === null) return 'checking';
  if (registrationMode !== 'invite' || bootstrap !== 'done') return 'form';
  if (invite?.valid) return 'form';
  if (inviteToken && !invite) return 'checking';
  return 'invite-only';
}

const SIGNUP_ERRORS: Record<string, string> = {
  BOOTSTRAP_REQUIRED:
    'まだ管理者が作成されていません。最初の登録には初期管理者トークンが必要です。',
  INVITE_INVALID: '招待リンクが無効か、期限切れか、すでに使われています。',
  INVITE_REQUIRED: 'このサイトは招待制です。招待リンクから登録してください。',
  REGISTRATION_CLOSED: 'このサイトでは現在、新規登録を受け付けていません。',
};

const VERIFIED_NOTICE = 'メールアドレスを確認しました。ログインしてください。';
const SIGNUP_VERIFY_NOTICE =
  '登録しました。確認メールを送ったので、メール内のリンクでアドレスを確認してからログインしてください。';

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

/** GitHub's mark (Octicons mark-github), drawn in the button's text color. */
function GithubMark() {
  return (
    <svg className="auth-button-icon" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
      <path
        fill="currentColor"
        d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"
      />
    </svg>
  );
}

/** Which legal pages the admin has published (PublicSite.legal). */
export interface LegalLinks {
  terms: boolean;
  privacy: boolean;
}

/** Button labels on the sign-up form: ask for consent only when both documents exist. */
export function signupLabels(legal: LegalLinks | undefined): { submit: string; github: string } {
  return legal?.terms && legal.privacy
    ? {
        submit: '利用規約とプライバシーポリシーに同意して登録',
        github: '利用規約とプライバシーポリシーに同意して GitHub で登録',
      }
    : { submit: '登録する', github: 'GitHub で登録' };
}

function LegalNotice({ legal }: { legal: LegalLinks | undefined }) {
  if (!legal?.terms && !legal?.privacy) return null;
  const terms = legal.terms && (
    <a href="/terms" target="_blank" rel="noopener">
      利用規約
    </a>
  );
  const privacy = legal.privacy && (
    <a href="/privacy" target="_blank" rel="noopener">
      プライバシーポリシー
    </a>
  );
  return (
    <p className="muted small legal-notice">
      {terms && privacy ? (
        <>
          登録の前に{terms}と{privacy}をお読みください。登録すると、両方に同意したものとします。
        </>
      ) : (
        <>登録の前に{terms || privacy}をお読みください。</>
      )}
    </p>
  );
}

export function AuthForm({ mode, legal }: { mode: Mode; legal?: LegalLinks }) {
  const labels = signupLabels(legal);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [registrationMode, setRegistrationMode] = useState<string | null>(null);
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  // Read like bootstrapToken: only the browser has the query.
  const [inviteToken] = useState(() =>
    typeof window === 'undefined'
      ? null
      : new URLSearchParams(window.location.search).get('invite'),
  );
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
    if (mode === 'login' && new URLSearchParams(window.location.search).get('verified')) {
      // After the emailed verification link (it never signs in by itself).
      // oxlint-disable-next-line react/set-state-in-effect
      setNotice(VERIFIED_NOTICE);
    }
    if (mode !== 'signup') return;
    fetch('/api/registration')
      .then((res) => res.json() as Promise<{ mode: string; bootstrap?: BootstrapState }>)
      .then((r) => {
        setRegistrationMode(r.mode);
        setBootstrap(r.bootstrap ?? null);
      })
      .catch(() => setRegistrationMode('unknown'));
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
        <button type="button" className="button" onClick={() => void authClient.signOut()}>
          ログアウト
        </button>
      </div>
    );
  }

  const hasAlternatives = Boolean((mode === 'login' && config?.passkey) || config?.github);
  const view =
    mode === 'signup' ? signupView({ registrationMode, bootstrap, inviteToken, invite }) : 'form';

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
            // Where the address-verification link lands (it does not sign in).
            callbackURL: '/login?verified=1',
          })
        : await authClient.signIn.email({ email, password });
    setPending(false);
    if (result.error) {
      setError(
        (result.error.code && SIGNUP_ERRORS[result.error.code]) || authErrorText(result.error),
      );
      return;
    }
    if (mode === 'signup' && !result.data?.token) {
      // Email delivery is on: the account can sign in once the address is verified.
      setNotice(SIGNUP_VERIFY_NOTICE);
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
      {view === 'invite-only' && (
        <>
          <p className="muted">このサイトは招待制です。招待リンクから登録してください。</p>
          <p className="small">
            アカウントをお持ちの方は <a href="/login">ログイン</a>
          </p>
        </>
      )}
      {view === 'checking' && <p className="muted">登録の受付状況を確認しています…</p>}
      {mode === 'signup' && bootstrap === 'done' && registrationMode === 'approval' && (
        <p className="muted">登録後、管理者の承認を受けると使えるようになります。</p>
      )}
      {view === 'form' && (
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
              <input name="name" required maxLength={50} autoComplete="nickname" />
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
          {notice && <p className="notice">{notice}</p>}
          {mode === 'signup' && <LegalNotice legal={legal} />}
          <button
            type="submit"
            className="button primary auth-button auth-submit"
            disabled={pending}
          >
            {mode === 'signup' ? labels.submit : 'ログイン'}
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
      )}
      {view === 'form' && hasAlternatives && (
        <div className="auth-alternatives">
          <p className="auth-divider">
            <span>または</span>
          </p>
          {mode === 'login' && config?.passkey && (
            <button
              type="button"
              className="button auth-button"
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
              className="button auth-button"
              onClick={() =>
                void (async () => {
                  if (mode === 'signup') {
                    const problem =
                      (await claimBootstrap(bootstrap, bootstrapToken)) ??
                      (await claimInvite(invite));
                    if (problem) {
                      setError(problem);
                      return;
                    }
                  }
                  await authClient.signIn.social({
                    provider: 'github',
                    // Return to where the user came from (e.g. the MCP consent screen /oauth/authorize?...).
                    callbackURL: (() => {
                      const next = new URLSearchParams(window.location.search).get('next');
                      return next ? safeNextPath(next) : mode === 'signup' ? '/dashboard' : '/';
                    })(),
                  });
                })()
              }
            >
              <GithubMark />
              {mode === 'signup' ? labels.github : 'GitHub でログイン'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
