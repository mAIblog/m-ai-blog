'use client';

import { useState } from 'react';
import { api, errorMessage } from './api.ts';
import { useResource } from './hooks.ts';
import { ErrorText } from './ui.tsx';

interface ReactionSettingsJson {
  enabled: boolean;
}

/** Whether readers can react to the blog's posts with emoji (design §7.7). */
export function ReactionSettingsForm({ blogId, canEdit }: { blogId: string; canEdit: boolean }) {
  const endpoint = `/api/blogs/${blogId}/reactions`;
  const settings = useResource<ReactionSettingsJson>(`reactions:${blogId}`, () =>
    api<ReactionSettingsJson>(endpoint),
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const data = settings.data;
  if (!data) {
    return settings.error ? <ErrorText error={settings.error} /> : <p className="dash-muted">…</p>;
  }

  const save = async (enabled: boolean) => {
    setPending(true);
    setError(null);
    try {
      await api(endpoint, { method: 'PUT', json: { enabled } });
      await settings.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="dash-form">
      <label className="dash-check">
        <input
          type="checkbox"
          checked={data.enabled}
          disabled={!canEdit || pending}
          onChange={(e) => void save(e.target.checked)}
        />
        記事へのリアクションを受け付ける
      </label>
      <span className="dash-small dash-muted">
        {data.enabled
          ? '記事ページに絵文字のリアクションと件数を表示します。'
          : '記事ページにリアクションを表示せず、新しいリアクション (ほかのサーバーからのものを含む) も受け付けません。これまでのリアクションは残り、有効に戻すとまた表示されます。'}
      </span>
      <ErrorText error={error} />
    </div>
  );
}
