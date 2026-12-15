'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { authClient, authErrorText, fetchAuthConfig, type AuthConfig } from '../lib/auth-client';
import { AccountDeletionPanel } from './account-deletion';

type Status = { kind: 'ok' | 'error'; text: string } | null;

function StatusLine({ status }: { status: Status }) {
  if (!status) return null;
  return (
    <p className={status.kind === 'error' ? 'error' : 'notice'} role="status">
      {status.text}
    </p>
  );
}

interface LinkedAccount {
  id: string;
  providerId: string;
  accountId: string;
}

interface PasskeyRow {
  id: string;
  name?: string | null;
  createdAt?: string | Date | null;
  deviceType?: string;
}

const formatDate = (value: string | Date | null | undefined) =>
  value ? new Date(value).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' }) : '';

function EmailPanel({
  email,
  verified,
  delivers,
}: {
  email: string;
  verified: boolean;
  delivers: boolean;
}) {
  // Mounted only on the client (after the session loads), so reading the URL here is safe.
  const [status, setStatus] = useState<Status>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('verified') && verified) {
      return { kind: 'ok', text: 'メールアドレスを確認しました。' };
    }
    if (params.get('error') && !params.get('link')) {
      return { kind: 'error', text: 'リンクが無効か、期限切れです。もう一度送ってください。' };
    }
    return null;
  });
  const [busy, setBusy] = useState(false);

  const logNote = delivers
    ? ''
    : ' (このインスタンスはメールを送らない設定のため、リンクはサーバーのログに出ています)';

  const resend = async () => {
    setBusy(true);
    const result = await authClient.sendVerificationEmail({
      email,
      callbackURL: '/account?verified=1',
    });
    setBusy(false);
    setStatus(
      result.error
        ? { kind: 'error', text: authErrorText(result.error) }
        : { kind: 'ok', text: `確認メールを送りました。${logNote}` },
    );
  };

  const change = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const value = new FormData(formElement).get('newEmail');
    const newEmail = typeof value === 'string' ? value.trim() : '';
    if (!newEmail) return;
    setBusy(true);
    const result = await authClient.changeEmail({ newEmail, callbackURL: '/account?verified=1' });
    setBusy(false);
    if (result.error) {
      setStatus({ kind: 'error', text: authErrorText(result.error) });
      return;
    }
    formElement.reset();
    setStatus({
      kind: 'ok',
      text: verified
        ? `いまのアドレス (${email}) に変更の承認リンクを送りました。承認すると新しいアドレスに確認メールが届きます。${logNote}`
        : `${newEmail} に確認メールを送りました。リンクを開くと変更されます。${logNote}`,
    });
  };

  return (
    <section className="admin-panel">
      <h2 className="admin-panel-title">メールアドレス</h2>
      <div className="login-method">
        <p className="account-address">
          {email}{' '}
          {verified ? (
            <span className="badge badge-active">確認済み</span>
          ) : (
            <span className="badge">未確認</span>
          )}
        </p>
        {!verified && (
          <>
            <p className="muted small">
              確認が済むまでも記事を書いたりレビューを依頼したりできますが、記事の公開承認と招待の発行はできません。
            </p>
            <div className="actions">
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void resend()}
              >
                確認メールを送る
              </button>
            </div>
          </>
        )}
      </div>
      <form className="form login-method" onSubmit={change}>
        <label>
          新しいメールアドレス
          <input name="newEmail" type="email" required maxLength={320} autoComplete="email" />
        </label>
        <div className="actions">
          <button type="submit" className="button" disabled={busy}>
            メールアドレスを変更
          </button>
        </div>
      </form>
      <StatusLine status={status} />
    </section>
  );
}

interface LoginMethods {
  accounts: LinkedAccount[];
  passkeys: PasskeyRow[];
}

const loadLoginMethods = async (): Promise<LoginMethods> => {
  const [accounts, passkeys] = await Promise.all([
    authClient.listAccounts(),
    authClient.passkey.listUserPasskeys(),
  ]);
  return {
    accounts: (accounts.data ?? []) as LinkedAccount[],
    passkeys: (passkeys.data ?? []) as PasskeyRow[],
  };
};

const formText = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
};

const LAST_METHOD_NOTE = '最後のログイン方法は外せません。先に別の方法を追加してください。';

function PasswordMethod({
  email,
  hasPassword,
  delivers,
}: {
  email: string;
  hasPassword: boolean;
  delivers: boolean;
}) {
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  const change = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setBusy(true);
    const result = await authClient.changePassword({
      currentPassword: formText(form, 'currentPassword'),
      newPassword: formText(form, 'newPassword'),
      revokeOtherSessions: true,
    });
    setBusy(false);
    if (result.error) {
      setStatus({ kind: 'error', text: authErrorText(result.error) });
      return;
    }
    formElement.reset();
    setStatus({
      kind: 'ok',
      text: 'パスワードを変更しました。ほかの端末のログインは解除されました。',
    });
  };

  // GitHub-only accounts set a password through the emailed reset link (proves the address).
  const requestLink = async () => {
    setBusy(true);
    const result = await authClient.requestPasswordReset({ email, redirectTo: '/reset-password' });
    setBusy(false);
    setStatus(
      result.error
        ? { kind: 'error', text: authErrorText(result.error) }
        : {
            kind: 'ok',
            text: `${email} にパスワード設定のリンクを送りました。${delivers ? '' : ' (メールを送らない設定のため、リンクはサーバーのログに出ています)'}`,
          },
    );
  };

  return (
    <div className="login-method">
      <h3 className="admin-subtitle">
        パスワード{' '}
        {hasPassword ? (
          <span className="badge badge-active">設定済み</span>
        ) : (
          <span className="badge">未設定</span>
        )}
      </h3>
      {hasPassword ? (
        <form className="form" onSubmit={change}>
          <label>
            いまのパスワード
            <input
              name="currentPassword"
              type="password"
              required
              autoComplete="current-password"
            />
          </label>
          <label>
            新しいパスワード
            <input
              name="newPassword"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
            />
          </label>
          <div className="actions">
            <button type="submit" className="button" disabled={busy}>
              パスワードを変更
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="muted small">
            パスワードを設定すると、メールアドレスとパスワードでもログインできます。登録メールアドレスに届くリンクから設定します。
          </p>
          <div className="actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void requestLink()}
            >
              パスワード設定のリンクをメールで受け取る
            </button>
          </div>
        </>
      )}
      <StatusLine status={status} />
    </div>
  );
}

/** Why adding a passkey / linking GitHub waits for a verified address (account pre-hijacking). */
const VERIFY_FIRST_NOTE =
  'パスキーの登録と GitHub 連携は、メールアドレスを確認してからできます (他人がそのアドレスで先に登録していた場合に、ログイン手段を仕込まれないようにするためです)。';

function GithubMethod({
  account,
  canRemove,
  canAdd,
  reload,
}: {
  account: LinkedAccount | undefined;
  canRemove: boolean;
  canAdd: boolean;
  reload: () => Promise<void>;
}) {
  // Client-only (mounted after the session loads). errorCallbackURL marks GitHub failures.
  const [status, setStatus] = useState<Status>(() => {
    const params = new URLSearchParams(window.location.search);
    const error = params.get('error');
    if (params.get('link') !== 'failed') return null;
    return {
      kind: 'error',
      text:
        error === 'account_already_linked_to_different_user'
          ? 'この GitHub アカウントは別のユーザーに連携されています。'
          : `GitHub と連携できませんでした (${error ?? 'unknown'})。`,
    };
  });

  const link = async () => {
    const result = await authClient.linkSocial({
      provider: 'github',
      callbackURL: '/account',
      errorCallbackURL: '/account?link=failed',
    });
    if (result?.error) setStatus({ kind: 'error', text: authErrorText(result.error) });
  };

  const unlink = async (target: LinkedAccount) => {
    if (!window.confirm('GitHub との連携を解除しますか？')) return;
    // accountId is Better Auth's account row id, not GitHub's user id.
    const result = await authClient.unlinkAccount({ accountId: target.id });
    if (result.error) {
      setStatus({ kind: 'error', text: authErrorText(result.error) });
      return;
    }
    setStatus({ kind: 'ok', text: '連携を解除しました。' });
    await reload();
  };

  return (
    <div className="login-method">
      <h3 className="admin-subtitle">
        GitHub{' '}
        {account ? (
          <span className="badge badge-active">連携中</span>
        ) : (
          <span className="badge">未連携</span>
        )}
      </h3>
      <p className="muted small">
        連携すると「GitHub でログイン」でもこのアカウントに入れます。GitHub
        のメールアドレスがこのアカウントと違っていてもかまいません。
      </p>
      <div className="actions">
        {account ? (
          <button
            type="button"
            className="button danger"
            disabled={!canRemove}
            title={canRemove ? undefined : LAST_METHOD_NOTE}
            onClick={() => void unlink(account)}
          >
            連携を解除
          </button>
        ) : (
          <button type="button" className="button" disabled={!canAdd} onClick={() => void link()}>
            GitHub と連携
          </button>
        )}
      </div>
      {account && !canRemove && <p className="muted small">{LAST_METHOD_NOTE}</p>}
      {!account && !canAdd && <p className="muted small">{VERIFY_FIRST_NOTE}</p>}
      <StatusLine status={status} />
    </div>
  );
}

function PasskeyMethod({
  passkeys,
  canRemove,
  canAdd,
  reload,
}: {
  passkeys: PasskeyRow[];
  canRemove: boolean;
  canAdd: boolean;
  reload: () => Promise<void>;
}) {
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const supported = 'PublicKeyCredential' in window;

  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const name = formText(new FormData(formElement), 'name').trim();
    setBusy(true);
    const result = await authClient.passkey.addPasskey(name ? { name } : {});
    setBusy(false);
    if (result?.error) {
      setStatus({
        kind: 'error',
        text: authErrorText(result.error, 'パスキーを登録できませんでした。'),
      });
      return;
    }
    formElement.reset();
    setStatus({ kind: 'ok', text: 'パスキーを登録しました。' });
    await reload();
  };

  const remove = async (passkey: PasskeyRow) => {
    if (!window.confirm(`パスキー「${passkey.name ?? '名前なし'}」を削除しますか？`)) return;
    const result = await authClient.passkey.deletePasskey({ id: passkey.id });
    if (result.error) {
      setStatus({ kind: 'error', text: authErrorText(result.error) });
      return;
    }
    setStatus({ kind: 'ok', text: 'パスキーを削除しました。' });
    await reload();
  };

  return (
    <div className="login-method">
      <h3 className="admin-subtitle">パスキー</h3>
      <p className="muted small">
        指紋・顔認証や端末の画面ロックでログインできます。登録した端末ごとに追加してください。
      </p>
      {passkeys.length === 0 ? (
        <p className="muted small">まだ登録していません。</p>
      ) : (
        <ul className="follow-list">
          {passkeys.map((p) => (
            <li key={p.id}>
              <span className="follow-who">
                {p.name ?? '名前なし'}{' '}
                <span className="muted small">{formatDate(p.createdAt)} に登録</span>
              </span>
              <button
                type="button"
                className="button danger"
                disabled={!canRemove}
                title={canRemove ? undefined : LAST_METHOD_NOTE}
                onClick={() => void remove(p)}
              >
                削除
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="form" onSubmit={add}>
        <label>
          名前 (任意。例: MacBook の Touch ID)
          <input name="name" maxLength={100} />
        </label>
        <div className="actions">
          <button type="submit" className="button primary" disabled={busy || !supported || !canAdd}>
            パスキーを追加
          </button>
        </div>
        {!supported && <p className="muted small">このブラウザはパスキーに対応していません。</p>}
        {supported && !canAdd && <p className="muted small">{VERIFY_FIRST_NOTE}</p>}
      </form>
      <StatusLine status={status} />
    </div>
  );
}

/**
 * Password, GitHub and passkeys in one place. The last way to sign in cannot be removed (the
 * server refuses too): Better Auth keeps at least one account row (password or GitHub), and a
 * passkey only goes when something else is left.
 */
function LoginMethodsPanel({
  email,
  verified,
  methods,
  githubEnabled,
  delivers,
  reload,
}: {
  email: string;
  verified: boolean;
  methods: LoginMethods;
  githubEnabled: boolean;
  delivers: boolean;
  reload: () => Promise<void>;
}) {
  const { accounts, passkeys } = methods;
  const github = accounts.find((a) => a.providerId === 'github');
  const total = accounts.length + passkeys.length;
  // The server enforces this too; without email delivery nobody could verify, so it is off.
  const canAdd = verified || !delivers;
  return (
    <section className="admin-panel">
      <h2 className="admin-panel-title">ログイン方法</h2>
      <PasswordMethod
        email={email}
        hasPassword={accounts.some((a) => a.providerId === 'credential')}
        delivers={delivers}
      />
      {(githubEnabled || github) && (
        <GithubMethod
          account={github}
          canRemove={accounts.length > 1}
          canAdd={canAdd}
          reload={reload}
        />
      )}
      <PasskeyMethod passkeys={passkeys} canRemove={total > 1} canAdd={canAdd} reload={reload} />
    </section>
  );
}

/** /account: email (verification, change), the ways to sign in, and account deletion. */
export function AccountSettings() {
  const { data: session, isPending } = authClient.useSession();
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [methods, setMethods] = useState<LoginMethods | null>(null);

  const reload = useCallback(() => loadLoginMethods().then(setMethods), []);

  useEffect(() => {
    fetchAuthConfig()
      .then(setConfig)
      .catch(() => setConfig(null));
  }, []);

  const userId = session?.user.id;
  useEffect(() => {
    if (!userId) return;
    let current = true;
    loadLoginMethods().then(
      (loaded) => {
        if (current) setMethods(loaded);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [userId]);

  if (isPending) return <p className="muted">読み込み中…</p>;
  if (!session) {
    return (
      <p>
        <a href="/login?next=%2Faccount">ログイン</a> してください。
      </p>
    );
  }

  const delivers = config?.emailDelivery ?? true;
  return (
    <div className="account-settings">
      <EmailPanel
        email={session.user.email}
        verified={session.user.emailVerified}
        delivers={delivers}
      />
      {methods ? (
        <LoginMethodsPanel
          email={session.user.email}
          verified={session.user.emailVerified}
          methods={methods}
          githubEnabled={config?.github ?? false}
          delivers={delivers}
          reload={reload}
        />
      ) : (
        <p className="muted">ログイン方法を読み込み中…</p>
      )}
      {methods && (
        <AccountDeletionPanel
          userId={session.user.id}
          hasPassword={methods.accounts.some((a) => a.providerId === 'credential')}
          hasPasskey={methods.passkeys.length > 0}
        />
      )}
    </div>
  );
}
