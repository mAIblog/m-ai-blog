'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { authClient, authErrorText } from '../lib/auth-client';

type Status = { kind: 'ok' | 'error'; text: string } | null;

type Outcome = 'delete' | 'leave' | 'transfer_required';

interface DeletionBlog {
  blogId: string;
  kind: 'user' | 'org';
  handle: string;
  title: string;
  role: string;
  outcome: Outcome;
  postCount: number;
}

type Blocker = { reason: 'last_admin' } | { reason: 'sole_owner'; blogId: string; handle: string };

interface DeletionPlan {
  blogs: DeletionBlog[];
  blockers: Blocker[];
  confirmation: { kind: 'handle' | 'email'; value: string };
  reauth: { freshSeconds: number; sessionFresh: boolean; emailDelivery: boolean };
}

type Method = 'password' | 'passkey' | 'email';

const REASONS: Record<string, string> = {
  invalid_password: 'パスワードが違います。',
  invalid_token: '確認メールのリンクが無効か、期限切れです。もう一度メールを送ってください。',
  reauth_required: '本人確認の有効時間が過ぎました。もう一度本人確認をしてください。',
  confirmation_mismatch: '入力した確認の文字列が一致しません。',
  too_many_attempts:
    '失敗が続いたため、しばらく削除できません。15 分ほど待ってからやり直してください。',
  last_admin: 'このインスタンスの最後の管理者は削除できません。',
  sole_owner: 'オーナーがあなただけの Org があります。',
  email_minute: '少し前に確認メールを送りました。1 分ほど待ってからやり直してください。',
  email_day: '今日はこのアドレスに送れるメールの上限に達しました。明日またお試しください。',
  email_failed: 'メールを送れませんでした。しばらくしてからやり直してください。',
  email_confirmation_unavailable: 'このインスタンスではメールでの確認を使えません。',
  cross_origin: 'このページからは操作できません。',
};

async function call<T>(input: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(input, {
    ...init,
    headers: init.body ? { 'Content-Type': 'application/json' } : {},
    credentials: 'same-origin',
  });
  const body = (await res.json().catch(() => null)) as
    | (T & { error?: string; reason?: string; message?: string; details?: { reason?: string } })
    | null;
  if (!res.ok) {
    const reason = body?.details?.reason ?? body?.reason;
    throw new Error(
      (reason && REASONS[reason]) ?? body?.message ?? body?.error ?? `HTTP ${res.status}`,
    );
  }
  return body as T;
}

const OUTCOME_TEXT: Record<Outcome, string> = {
  delete: '記事・画像ごと削除されます',
  leave: 'メンバーから外れます (ブログは残ります)',
  transfer_required: '先にオーナーをほかのメンバーに移してください',
};

function BlockerNotes({ blockers }: { blockers: Blocker[] }) {
  return (
    <ul className="error">
      {blockers.map((b) =>
        b.reason === 'last_admin' ? (
          <li key="last_admin">
            このインスタンスの最後の管理者は削除できません。先にほかのユーザーを管理者にしてください
            (<a href="/admin/users">ユーザー管理</a>)。
          </li>
        ) : (
          <li key={b.blogId}>
            Org「@{b.handle}」のオーナーはあなただけです。先にほかのメンバーをオーナーにしてください
            (<a href={`/dashboard/blogs/${b.blogId}`}>ブログの管理</a>)。
          </li>
        ),
      )}
    </ul>
  );
}

/**
 * Account deletion on /account (design §3.1): what happens to each blog, the export to take
 * first, re-authentication (password, passkey, or a link by email) and the handle to type.
 */
export function AccountDeletionPanel({
  userId,
  hasPassword,
  hasPasskey,
}: {
  userId: string;
  hasPassword: boolean;
  hasPasskey: boolean;
}) {
  const [plan, setPlan] = useState<DeletionPlan | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Mounted only on the client (after the session loads), so reading the URL here is safe. The
  // confirmation email links back here with a one-time token.
  const [token] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get('delete_token'),
  );
  const [open, setOpen] = useState(token !== null);
  const [method, setMethod] = useState<Method>(
    hasPassword ? 'password' : hasPasskey ? 'passkey' : 'email',
  );
  const [password, setPassword] = useState('');
  const [passkeyDone, setPasskeyDone] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Keep the one-time token out of the address bar (and the history) once it is read.
    const url = new URL(window.location.href);
    if (url.searchParams.has('delete_token')) {
      url.searchParams.delete('delete_token');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
    call<DeletionPlan>('/api/account/deletion').then(setPlan, (error: unknown) =>
      setLoadError(error instanceof Error ? error.message : String(error)),
    );
  }, []);

  if (loadError) {
    return (
      <section className="admin-panel" id="account-delete">
        <h2 className="admin-panel-title">アカウントを削除</h2>
        <p className="error">{loadError}</p>
      </section>
    );
  }
  if (!plan) return null;

  const deleted = plan.blogs.filter((b) => b.outcome === 'delete');
  const blocked = plan.blockers.length > 0;
  const expected = plan.confirmation.value;
  const normalize = (value: string) => value.trim().replace(/^@/, '').toLowerCase();
  const confirmed = normalize(confirmation) === normalize(expected);
  const reauthReady = token
    ? true
    : method === 'password'
      ? password.length > 0
      : method === 'passkey'
        ? passkeyDone
        : false;

  const verifyPasskey = async () => {
    setBusy(true);
    setStatus(null);
    const result = await authClient.signIn.passkey();
    if (result?.error) {
      setBusy(false);
      setStatus({
        kind: 'error',
        text: authErrorText(result.error, 'パスキーで確認できませんでした。'),
      });
      return;
    }
    const session = await authClient.getSession();
    setBusy(false);
    if (session.data?.user.id !== userId) {
      // Signed in as someone else: start over as that account.
      window.location.reload();
      return;
    }
    setPasskeyDone(true);
    setStatus({
      kind: 'ok',
      text: 'パスキーで本人確認しました。数分以内に削除を確定してください。',
    });
  };

  const sendEmail = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const sent = await call<{ emailDelivery: 'sent' | 'logged' }>('/api/account/deletion/email', {
        method: 'POST',
        body: '{}',
      });
      setStatus({
        kind: 'ok',
        text:
          sent.emailDelivery === 'sent'
            ? '登録メールアドレスに確認メールを送りました。30 分以内にリンクを開くと、この画面で削除を確定できます。'
            : '確認のリンクを作りました。このインスタンスはメールを送らない設定のため、リンクはサーバーのログに出ています。',
      });
    } catch (error) {
      setStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!confirmed || !reauthReady) return;
    setBusy(true);
    setStatus(null);
    try {
      await call('/api/account/deletion', {
        method: 'POST',
        body: JSON.stringify({
          confirmation,
          ...(token ? { token } : method === 'password' ? { password } : {}),
        }),
      });
      setStatus({ kind: 'ok', text: 'アカウントを削除しました。トップページに移動します。' });
      window.setTimeout(() => window.location.assign('/'), 1500);
    } catch (error) {
      setBusy(false);
      setStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    }
  };

  return (
    <section className="admin-panel" id="account-delete">
      <h2 className="admin-panel-title">アカウントを削除</h2>
      <p className="muted small">
        アカウントを削除すると元に戻せません。ログイン方法 (パスワード・GitHub
        連携・パスキー)、接続中の AI
        エージェント、通知とフォローも消えます。ほかのサーバーのフォロワーには、記事とアカウントの削除が届きます。
      </p>
      {plan.blogs.length > 0 && (
        <ul className="follow-list">
          {plan.blogs.map((b) => (
            <li key={b.blogId}>
              <span className="follow-who">
                {b.title} <span className="muted small">@{b.handle}</span>
              </span>
              <span className={b.outcome === 'transfer_required' ? 'error small' : 'muted small'}>
                {OUTCOME_TEXT[b.outcome]}
                {b.outcome === 'delete' && ` (記事 ${b.postCount} 件)`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {deleted.length > 0 && (
        <div className="login-method">
          <h3 className="admin-subtitle">先にデータをエクスポート</h3>
          <p className="muted small">
            削除されるブログの記事 (Markdown) と画像を zip
            でダウンロードできます。削除の前に保存しておいてください。
          </p>
          <div className="actions">
            {deleted.map((b) => (
              <a key={b.blogId} className="button" href={`/api/blogs/${b.blogId}/export`} download>
                @{b.handle} をエクスポート
              </a>
            ))}
          </div>
        </div>
      )}
      {blocked && <BlockerNotes blockers={plan.blockers} />}
      {!blocked && !open && (
        <div className="actions">
          <button type="button" className="button danger" onClick={() => setOpen(true)}>
            アカウントを削除する
          </button>
        </div>
      )}
      {!blocked && open && (
        <form className="form login-method" onSubmit={submit}>
          <h3 className="admin-subtitle">本人確認</h3>
          {token ? (
            <p className="muted small">
              確認メールのリンクから開きました。このまま削除を確定できます。
            </p>
          ) : (
            <>
              <div className="actions">
                {hasPassword && (
                  <label>
                    <input
                      type="radio"
                      name="method"
                      checked={method === 'password'}
                      onChange={() => setMethod('password')}
                    />{' '}
                    パスワード
                  </label>
                )}
                {hasPasskey && (
                  <label>
                    <input
                      type="radio"
                      name="method"
                      checked={method === 'passkey'}
                      onChange={() => setMethod('passkey')}
                    />{' '}
                    パスキー
                  </label>
                )}
                <label>
                  <input
                    type="radio"
                    name="method"
                    checked={method === 'email'}
                    onChange={() => setMethod('email')}
                  />{' '}
                  確認メール
                </label>
              </div>
              {method === 'password' && (
                <label>
                  いまのパスワード
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                  />
                </label>
              )}
              {method === 'passkey' && (
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    disabled={busy || passkeyDone}
                    onClick={() => void verifyPasskey()}
                  >
                    {passkeyDone ? 'パスキーで確認済み' : 'パスキーで本人確認'}
                  </button>
                </div>
              )}
              {method === 'email' && (
                <>
                  <p className="muted small">
                    登録メールアドレスに確認のリンクを送ります。リンクを開くと、この画面で削除を確定できます。
                  </p>
                  <div className="actions">
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => void sendEmail()}
                    >
                      確認メールを送る
                    </button>
                  </div>
                </>
              )}
            </>
          )}
          <label>
            {plan.confirmation.kind === 'handle'
              ? `確認のため、あなたのブログのハンドル (${expected}) を入力してください`
              : `確認のため、登録メールアドレス (${expected}) を入力してください`}
            <input
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <div className="actions">
            <button
              type="submit"
              className="button danger"
              disabled={busy || !confirmed || !reauthReady}
            >
              アカウントを完全に削除
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => setOpen(false)}>
              やめる
            </button>
          </div>
        </form>
      )}
      <StatusLine status={status} />
    </section>
  );
}

function StatusLine({ status }: { status: Status }) {
  if (!status) return null;
  return (
    <p className={status.kind === 'error' ? 'error' : 'notice'} role="status">
      {status.text}
    </p>
  );
}
