'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { followCall } from './follow-api.ts';

const AP_API = '/api/plugins/activitypub';

/** Follow a blog by handle, @user@host or URL. */
export function FollowForm({ federation }: { federation: boolean }) {
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!target.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await followCall('/api/follows', { method: 'POST', body: JSON.stringify({ target }) });
      window.location.reload();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form className="form follow-form" onSubmit={submit}>
      <label>
        <span>フォローするブログ</span>
        <input
          type="text"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder={federation ? '@handle / @user@example.com / URL' : '@handle'}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </label>
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy || !target.trim()}>
          フォロー
        </button>
      </div>
      {!federation && (
        <p className="muted small">
          連合が無効なので、このインスタンスのブログだけフォローできます。
        </p>
      )}
      {error && (
        <p className="error" role="status">
          {error}
        </p>
      )}
    </form>
  );
}

/** A button that calls the API once and reloads the page. */
export function ActionButton(props: {
  label: string;
  url: string;
  method: 'POST' | 'DELETE';
  confirm?: string;
  danger?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    if (props.confirm && !window.confirm(props.confirm)) return;
    setBusy(true);
    setError(null);
    try {
      await followCall(props.url, { method: props.method });
      window.location.reload();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className={props.danger ? 'button danger' : 'button'}
        disabled={busy}
        onClick={run}
      >
        {props.label}
      </button>
      {error && (
        <span className="error small" role="status">
          {error}
        </span>
      )}
    </>
  );
}

interface BlogSettings {
  manuallyApprovesFollowers: boolean;
  blocked: string[];
}

/** Per-blog federation settings: approve followers by hand, block hosts / actors. */
export function BlogFederationSettings({ blogId }: { blogId: string }) {
  const [settings, setSettings] = useState<BlogSettings | null>(null);
  const [blocked, setBlocked] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const url = `${AP_API}/blogs/${blogId}/settings`;

  useEffect(() => {
    let cancelled = false;
    followCall<BlogSettings>(url)
      .then((loaded) => {
        if (cancelled) return;
        setSettings(loaded);
        setBlocked(loaded.blocked.join('\n'));
      })
      .catch((err: Error) => {
        if (!cancelled) setStatus({ kind: 'error', text: err.message });
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  if (!settings) {
    return status ? <p className="error small">{status.text}</p> : null;
  }

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const saved = await followCall<BlogSettings>(url, {
        method: 'PUT',
        body: JSON.stringify({
          manuallyApprovesFollowers: settings.manuallyApprovesFollowers,
          blocked: blocked
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
        }),
      });
      setSettings(saved);
      setBlocked(saved.blocked.join('\n'));
      setStatus({ kind: 'ok', text: '保存しました。' });
    } catch (err) {
      setStatus({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="follow-settings">
      <summary>リモートからのフォローの設定</summary>
      <form className="form" onSubmit={save}>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.manuallyApprovesFollowers}
            onChange={(e) =>
              setSettings({ ...settings, manuallyApprovesFollowers: e.target.checked })
            }
          />
          <span>
            フォローを承認制にする{' '}
            <span className="muted small">承認するまで記事は配信されません。</span>
          </span>
        </label>
        <label>
          <span>ブロックするホスト / アカウントの URL (1 行に 1 つ)</span>
          <textarea rows={3} value={blocked} onChange={(e) => setBlocked(e.target.value)} />
        </label>
        <div className="actions">
          <button type="submit" className="button primary" disabled={busy}>
            保存
          </button>
        </div>
        {status && (
          <p className={status.kind === 'error' ? 'error' : 'notice'} role="status">
            {status.text}
          </p>
        )}
      </form>
    </details>
  );
}
