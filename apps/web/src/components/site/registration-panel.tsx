'use client';

import { useState, type FormEvent } from 'react';
import type { RegistrationMode } from '@m-ai-blog/core';
import { adminCall, type Status } from './admin-api.ts';

const MODES: { value: RegistrationMode; label: string; hint: string }[] = [
  {
    value: 'invite',
    label: '招待制',
    hint: '管理者や Org が発行した招待リンクからだけ登録できます。',
  },
  {
    value: 'approval',
    label: '承認制',
    hint: '誰でも申請できます。管理者が承認するまで何もできません。',
  },
  { value: 'open', label: '公開', hint: '誰でもすぐに登録できます。' },
];

export function RegistrationPanel({ initial }: { initial: RegistrationMode }) {
  const [mode, setMode] = useState(initial);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await adminCall<{ mode: RegistrationMode }>('/api/admin/registration', {
        method: 'PUT',
        body: JSON.stringify({ mode }),
      });
      setMode(res.mode);
      setStatus({ kind: 'ok', text: '保存しました。' });
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="admin-panel">
      <h2 className="admin-panel-title">登録方式</h2>
      <form className="form" onSubmit={save}>
        {MODES.map((m) => (
          <label key={m.value} className="check">
            <input
              type="radio"
              name="registration-mode"
              value={m.value}
              checked={mode === m.value}
              onChange={() => setMode(m.value)}
            />
            <span>
              {m.label} <span className="muted small">{m.hint}</span>
            </span>
          </label>
        ))}
        <p className="muted small">
          招待リンクの発行と承認待ちの確認は <a href="/admin/users">ユーザー管理</a> で行います。
        </p>
        <div className="actions">
          <button type="submit" className="button primary" disabled={busy}>
            保存
          </button>
        </div>
      </form>
      {status && (
        <p className={status.kind === 'error' ? 'error' : 'notice'} role="status">
          {status.text}
        </p>
      )}
    </section>
  );
}
