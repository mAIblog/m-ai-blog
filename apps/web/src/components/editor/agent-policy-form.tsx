'use client';

import { useState, type FormEvent } from 'react';
import { api, errorMessage } from './api.ts';
import { useResource } from './hooks.ts';
import type { AgentPolicyJson } from './types.ts';
import { ErrorText } from './ui.tsx';

/** Blog settings: whether agents holding posts:publish may schedule posts without approval. */
export function AgentPolicyForm({ blogId }: { blogId: string }) {
  const policy = useResource(`agent-policy:${blogId}`, () =>
    api<AgentPolicyJson>(`/api/blogs/${blogId}/agent-policy`),
  );
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const data = policy.data;
  if (!data) return <ErrorText error={policy.error} />;

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const rawTopics = form.get('allowedTopics');
    const topics = (typeof rawTopics === 'string' ? rawTopics : '')
      .split(/[,、\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    setError(null);
    setMessage(null);
    try {
      policy.setData(
        await api<AgentPolicyJson>(`/api/blogs/${blogId}/agent-policy`, {
          method: 'PUT',
          json: {
            autoPublishEnabled: form.get('autoPublishEnabled') === 'on',
            dailyLimit: Number(form.get('dailyLimit')),
            graceMinutes: Number(form.get('graceMinutes')),
            allowedTopics: topics.length > 0 ? topics : null,
          },
        }),
      );
      setMessage('保存しました。');
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <form className="dash-form" onSubmit={(e) => void onSubmit(e)}>
      <fieldset disabled={!data.canEdit} className="dash-form" style={{ border: 0, padding: 0 }}>
        <label className="dash-row">
          <input
            type="checkbox"
            name="autoPublishEnabled"
            defaultChecked={data.autoPublishEnabled}
          />
          「承認なしで公開」を許可したエージェントに、承認なしの公開予約を認める
        </label>
        <div className="dash-row">
          <label className="dash-field">
            1 日 (24 時間) の上限
            <input
              type="number"
              name="dailyLimit"
              min={0}
              max={100}
              defaultValue={data.dailyLimit}
            />
          </label>
          <label className="dash-field">
            公開までの猶予 (分)
            <input
              type="number"
              name="graceMinutes"
              min={0}
              max={10080}
              defaultValue={data.graceMinutes}
            />
          </label>
        </div>
        <label className="dash-field">
          許可するトピック (カンマ区切り。空ならすべて)
          <input
            name="allowedTopics"
            defaultValue={(data.allowedTopics ?? []).join(', ')}
            placeholder="react, cloudflare"
          />
        </label>
        {data.canEdit && (
          <div className="dash-row">
            <button type="submit">保存</button>
          </div>
        )}
      </fieldset>
      <p className="dash-muted dash-small">
        直近 24 時間のエージェント公開: {data.publishedInLast24h} 件。
        猶予時間中は予約一覧から取り消せます (インスタンスの最小猶予より短くはなりません)。
        {!data.canEdit && ' 変更できるのはブログの管理者です。'}
      </p>
      {message && <p className="dash-small">{message}</p>}
      <ErrorText error={error} />
    </form>
  );
}
