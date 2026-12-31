'use client';

import { useState } from 'react';
import { useRouter } from 'waku';
import { api, errorMessage } from './api.ts';
import { canDeletePost, deletePostWarnings } from './delete-post.ts';
import type { PostJson } from './types.ts';
import { Dialog, ErrorText } from './ui.tsx';

export function DeletePostPanel({
  post,
  title,
  canApprove,
}: {
  post: PostJson;
  title: string;
  canApprove: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allowed = canDeletePost(post, canApprove);

  const remove = async () => {
    setPending(true);
    setError(null);
    try {
      await api(`/api/posts/${post.id}`, { method: 'DELETE' });
      void router.push(`/dashboard/blogs/${post.blogId}`);
    } catch (e) {
      setError(errorMessage(e));
      setPending(false);
    }
  };

  return (
    <details className="dash-panel">
      <summary>記事の削除</summary>
      <div>
        <button
          type="button"
          className="dash-danger"
          disabled={!allowed}
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
        >
          この記事を削除
        </button>
      </div>
      {!allowed && (
        <p className="dash-small dash-muted">
          公開中の記事を削除できるのはオーナー・管理者・編集者です。
        </p>
      )}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        dismissible={!pending}
        title="記事を削除しますか?"
      >
        <p>「{title}」</p>
        {deletePostWarnings(post).map((warning) => (
          <p key={warning} className="dash-small">
            {warning}
          </p>
        ))}
        <ErrorText error={error} />
        <div className="dash-row">
          <button type="button" disabled={pending} onClick={() => setOpen(false)}>
            やめる
          </button>
          <button
            type="button"
            className="dash-danger"
            disabled={pending}
            onClick={() => void remove()}
          >
            {pending ? '削除中…' : '削除する'}
          </button>
        </div>
      </Dialog>
    </details>
  );
}
