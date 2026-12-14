'use client';

import { useState } from 'react';
import { Link } from 'waku';
import { api } from './api.ts';
import {
  ap,
  federationError,
  GRANT_STATE_LABELS,
  OPERATION_LABELS,
  type RemoteGrantJson,
  type RemotePostJson,
} from './federation-api.ts';
import { formatDateTime, STATUS_LABELS } from './format.ts';
import { useResource } from './hooks.ts';
import { singleSuggestion } from './remote-edit.ts';
import type { BlogJson, MyBlogJson, PostStatus } from './types.ts';
import { ErrorText } from './ui.tsx';

interface Loaded {
  grant: RemoteGrantJson;
  remote: RemotePostJson | null;
  blog: BlogJson | null;
}

async function load(grantId: string): Promise<Loaded> {
  const [opened, mine] = await Promise.all([
    ap<{ grant: RemoteGrantJson; remote: RemotePostJson | null }>(
      `/remote-grants/${encodeURIComponent(grantId)}`,
    ),
    api<{ blogs: MyBlogJson[] }>('/api/blogs'),
  ]);
  const blog = mine.blogs.find((b) => b.actor.id === opened.grant.orgActorId)?.blog ?? null;
  return { ...opened, blog };
}

function Editor({
  grant,
  remote,
  reload,
}: {
  grant: RemoteGrantJson;
  remote: RemotePostJson;
  reload: () => Promise<void>;
}) {
  const [title, setTitle] = useState(remote.revision.title);
  const [body, setBody] = useState(remote.revision.bodyMd);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // Follow the server's head without remounting, so the status message survives a save.
  const [syncedHead, setSyncedHead] = useState(remote.revision.id);
  if (syncedHead !== remote.revision.id) {
    setSyncedHead(remote.revision.id);
    setTitle(remote.revision.title);
    setBody(remote.revision.bodyMd);
  }

  const operations = remote.grant.operations;
  const canEdit = operations.includes('edit');
  const canPublish = operations.includes('publish');
  const dirty = title !== remote.revision.title || body !== remote.revision.bodyMd;
  const base = `/remote-grants/${grant.id}`;
  const head = remote.revision.id;

  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const done = await action();
      await reload();
      setMessage(done);
    } catch (e) {
      setError(federationError(e));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const saved = await ap<RemotePostJson & { created: boolean }>(`${base}/draft`, {
        method: 'PUT',
        json: { baseRevisionId: head, title, bodyMd: body },
      });
      return saved.created
        ? `r${saved.revision.number} として保存しました。相手のサーバーにあなたの名前で記録されています。`
        : '内容が同じため、新しいリビジョンは作られませんでした。';
    });

  const suggest = () =>
    run(async () => {
      const suggestion = singleSuggestion(remote.revision.bodyMd, body);
      if (!suggestion) return '本文に変更がありません。';
      await ap(`${base}/suggestions`, {
        method: 'POST',
        json: { revisionId: head, suggestions: [{ ...suggestion, comment: note.trim() || null }] },
      });
      setNote('');
      return '提案を送りました。採否は著者側で決まります。';
    });

  const review = () =>
    run(async () => {
      await ap(`${base}/review`, {
        method: 'POST',
        json: { revisionId: head, note: note.trim() || null },
      });
      setNote('');
      return 'レビューを依頼しました。公開は著者側の承認を経て行われます。';
    });

  const publish = () =>
    run(async () => {
      await ap(`${base}/publish`, { method: 'POST', json: { revisionId: head } });
      return '公開を予約しました。猶予時間のあと、著者のサーバーで公開されます。';
    });

  return (
    <>
      <div className="dash-row">
        <span className="dash-badge" data-status={remote.post.status}>
          {STATUS_LABELS[remote.post.status as PostStatus] ?? remote.post.status}
        </span>
        <span className="dash-small dash-muted">
          r{remote.revision.number} ・ 任された操作:{' '}
          {operations.map((o) => OPERATION_LABELS[o]).join('・')} ・ 期限{' '}
          {formatDateTime(remote.grant.expiresAt)}
        </span>
        {remote.post.url && remote.post.publishedRevisionId && (
          <a className="dash-small" href={remote.post.url} rel="noopener noreferrer">
            公開ページ
          </a>
        )}
      </div>
      {!canEdit && (
        <p className="dash-muted dash-small">
          この委任では提案だけを送れます。本文を書き換えて「提案を送る」を押すと、変更箇所が 1
          件の提案として著者に届きます。
        </p>
      )}
      <div className="dash-form">
        <label className="dash-field">
          <span>タイトル</span>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            readOnly={!canEdit}
            maxLength={200}
          />
        </label>
        <label className="dash-field">
          <span>本文 (Markdown)</span>
          <textarea
            className="editor-textarea remote-textarea"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={22}
            spellCheck={false}
          />
        </label>
        <label className="dash-field">
          <span>{canEdit ? 'レビュー依頼のメモ (任意)' : '提案のコメント (任意)'}</span>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
          />
        </label>
        <ErrorText error={error} />
        {message && (
          <p className="dash-notice" role="status">
            {message}
          </p>
        )}
        <div className="dash-row">
          {canEdit ? (
            <>
              <button
                type="button"
                className="dash-primary"
                disabled={busy || !dirty}
                onClick={() => void save()}
              >
                下書きを保存
              </button>
              <button type="button" disabled={busy || dirty} onClick={() => void review()}>
                レビューを依頼
              </button>
              {canPublish && (
                <button type="button" disabled={busy || dirty} onClick={() => void publish()}>
                  公開を予約
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              className="dash-primary"
              disabled={busy || body === remote.revision.bodyMd}
              onClick={() => void suggest()}
            >
              提案を送る
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => void reload()}>
            読み込み直す
          </button>
        </div>
        {canEdit && dirty && (
          <p className="dash-muted dash-small">
            レビュー依頼{canPublish ? '・公開予約' : ''}は、保存したあとに行えます。
          </p>
        )}
      </div>
    </>
  );
}

/** Editing a post that lives on another server, under an edit grant given to one of the viewer's orgs. */
export function RemoteEditor({ grantId }: { grantId: string }) {
  const data = useResource(`remote-grant:${grantId}`, () => load(grantId));
  if (data.error && !data.data) {
    return (
      <>
        <p className="dash-error" role="alert">
          委任された記事を開けませんでした。
        </p>
        <p className="dash-muted dash-small">{data.error}</p>
      </>
    );
  }
  if (!data.data) return <p className="dash-muted">相手のサーバーから読み込み中…</p>;
  const { grant, remote, blog } = data.data;
  const host = new URL(grant.grantorUri).host;

  return (
    <>
      <div className="dash-form" style={{ gap: '0.25rem' }}>
        {blog && (
          <Link to={`/dashboard/blogs/${blog.id}/federation`} className="dash-small">
            ← {blog.title} の連携
          </Link>
        )}
        <h1>{remote?.revision.title || grant.title || '(無題)'}</h1>
        <span className="dash-muted dash-small">
          {host} にある記事を、委任を受けて編集しています。
          {grant.postUrl && (
            <>
              {' '}
              <a href={grant.postUrl} rel="noopener noreferrer">
                元の記事
              </a>
            </>
          )}
        </span>
      </div>
      {remote ? (
        <Editor key={grant.id} grant={grant} remote={remote} reload={data.reload} />
      ) : (
        <p className="dash-error" role="alert">
          この委任は{GRANT_STATE_LABELS[grant.state]}のため、編集できません。
        </p>
      )}
    </>
  );
}
