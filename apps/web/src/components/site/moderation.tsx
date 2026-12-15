'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { followCall } from './follow-api.ts';

export type ReportTarget =
  | { type: 'post'; postId: string }
  | { type: 'remote_actor'; remoteActorId: string }
  | { type: 'remote_object'; inboxItemId: string };

export const REPORT_REASON_LABEL = {
  spam: 'スパム・宣伝',
  abuse: '嫌がらせ・差別',
  illegal: '違法な内容',
  sensitive: '不快な内容 (性的・暴力的など)',
  impersonation: 'なりすまし',
  other: 'その他',
} as const;

type Reason = keyof typeof REPORT_REASON_LABEL;

/** Opens a small form to report a post, an account or a remote post to the instance admins. */
export function ReportButton(props: {
  target: ReportTarget;
  /** What is reported, for the form's heading (e.g. 「この記事」). */
  subject: string;
  signedIn: boolean;
  /** Signed-out visitors go to the login page and come back here. */
  returnTo?: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<Reason>('spam');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  if (!props.signedIn) {
    return (
      <a
        className="report-link small"
        href={`/login?next=${encodeURIComponent(props.returnTo ?? '/')}`}
      >
        通報する
      </a>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      const res = await followCall<{ report: { created: boolean } }>('/api/moderation/reports', {
        method: 'POST',
        body: JSON.stringify({ target: props.target, reason, comment: comment.trim() || null }),
      });
      setStatus({
        kind: 'ok',
        text: res.report.created
          ? '通報を受け付けました。管理者が確認します。'
          : 'すでに通報済みです。管理者の確認を待っています。',
      });
      setComment('');
    } catch (err) {
      setStatus({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="report">
      <button
        type="button"
        className="button-link small"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setStatus(null);
        }}
      >
        通報する
      </button>
      {open && (
        <form className="form report-form" onSubmit={submit}>
          <p className="small">{props.subject}をインスタンスの管理者に通報します。</p>
          <label>
            <span>理由</span>
            <select value={reason} onChange={(e) => setReason(e.target.value as Reason)}>
              {(Object.keys(REPORT_REASON_LABEL) as Reason[]).map((key) => (
                <option key={key} value={key}>
                  {REPORT_REASON_LABEL[key]}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>
              詳しい内容 {reason === 'other' ? '(必須)' : '(任意)'}{' '}
              <span className="muted small">管理者だけが読みます。</span>
            </span>
            <textarea
              rows={3}
              maxLength={1000}
              value={comment}
              required={reason === 'other'}
              onChange={(e) => setComment(e.target.value)}
            />
          </label>
          <div className="actions">
            <button type="submit" className="button danger" disabled={busy}>
              通報する
            </button>
            <button type="button" className="button" onClick={() => setOpen(false)}>
              閉じる
            </button>
          </div>
          {status && (
            <p className={status.kind === 'error' ? 'error small' : 'notice small'} role="status">
              {status.text}
            </p>
          )}
        </form>
      )}
    </span>
  );
}

/** Blocks a remote account (or its whole server) after a confirmation, then reloads. */
export function BlockButton(props: { remoteActorId: string; name: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    if (
      !window.confirm(
        `${props.name} をブロックしますか？ あなたのブログのフォロワーから外れ、タイムラインにも表示されなくなります。`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await followCall('/api/moderation/blocks', {
        method: 'POST',
        body: JSON.stringify({ remoteActorId: props.remoteActorId }),
      });
      window.location.reload();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" className="button danger" disabled={busy} onClick={run}>
        ブロック
      </button>
      {error && (
        <span className="error small" role="status">
          {error}
        </span>
      )}
    </>
  );
}

interface BlockJson {
  id: string;
  kind: 'domain' | 'actor';
  value: string;
  createdAt: string;
}

/** The user's blocks: add an account or a server, remove a block. */
export function BlockList() {
  const [blocks, setBlocks] = useState<BlockJson[] | null>(null);
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const load = () =>
    followCall<{ blocks: BlockJson[] }>('/api/moderation/blocks').then(
      (res) => setBlocks(res.blocks),
      (err: Error) => setStatus({ kind: 'error', text: err.message }),
    );

  useEffect(() => {
    let cancelled = false;
    followCall<{ blocks: BlockJson[] }>('/api/moderation/blocks').then(
      (res) => {
        if (!cancelled) setBlocks(res.blocks);
      },
      (err: Error) => {
        if (!cancelled) setStatus({ kind: 'error', text: err.message });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!target.trim()) return;
    setBusy(true);
    setStatus(null);
    try {
      await followCall('/api/moderation/blocks', {
        method: 'POST',
        body: JSON.stringify({ target: target.trim() }),
      });
      setTarget('');
      setStatus({ kind: 'ok', text: 'ブロックしました。' });
      await load();
    } catch (err) {
      setStatus({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (block: BlockJson) => {
    if (!window.confirm(`${block.value} のブロックを解除しますか？`)) return;
    try {
      await followCall(`/api/moderation/blocks/${block.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setStatus({ kind: 'error', text: (err as Error).message });
    }
  };

  return (
    <div className="block-list">
      <form className="form follow-form" onSubmit={add}>
        <label>
          <span>ブロックするアカウントまたはサーバー</span>
          <input
            type="text"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder="@user@example.com / URL / example.com"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={500}
          />
        </label>
        <div className="actions">
          <button type="submit" className="button danger" disabled={busy || !target.trim()}>
            ブロック
          </button>
        </div>
      </form>
      <p className="muted small">
        ブロックした相手はあなたのブログをフォローできなくなり (今のフォロワーからも外れます)、
        あなたもフォローをやめ、タイムラインに表示されなくなります。サーバーを指定するとサブドメインも含みます。
      </p>
      {blocks && blocks.length > 0 && (
        <ul className="follow-list">
          {blocks.map((block) => (
            <li key={block.id}>
              <span className="follow-who">
                <span className="badge">{block.kind === 'domain' ? 'サーバー' : 'アカウント'}</span>{' '}
                <span className="small">{block.value}</span>
              </span>
              <button type="button" className="button" onClick={() => void remove(block)}>
                解除
              </button>
            </li>
          ))}
        </ul>
      )}
      {blocks && blocks.length === 0 && (
        <p className="muted small">ブロックしている相手はいません。</p>
      )}
      {status && (
        <p className={status.kind === 'error' ? 'error small' : 'notice small'} role="status">
          {status.text}
        </p>
      )}
    </div>
  );
}
