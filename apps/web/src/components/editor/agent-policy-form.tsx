'use client';

import { useState, type FormEvent } from 'react';
import { api, errorMessage } from './api.ts';
import { useResource } from './hooks.ts';
import { AGENT_QUOTA_LABELS, usageText } from './agent-quotas.ts';
import type { AgentPolicyJson, AgentQuotaKind } from './types.ts';
import { ErrorText } from './ui.tsx';

/** Blog fields that make the instance's daily agent quotas stricter (publishes: dailyLimit). */
const BLOG_LIMIT_FIELDS = {
  drafts: 'dailyDraftLimit',
  reviews: 'dailyReviewLimit',
  uploads: 'dailyUploadLimit',
  imports: 'dailyImportLimit',
} as const satisfies Partial<Record<AgentQuotaKind, keyof AgentPolicyJson>>;

const limitValue = (raw: FormDataEntryValue | null): number | null =>
  typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : null;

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
            agentSitePublish:
              form.get('agentSitePublish') === 'immediate' ? 'immediate' : 'after_grace',
            ...(data.instanceAllowsAgentExpedite && {
              allowAgentExpedite: form.get('allowAgentExpedite') === 'on',
            }),
            ...Object.fromEntries(
              Object.values(BLOG_LIMIT_FIELDS).map((field) => [field, limitValue(form.get(field))]),
            ),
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
          「承認なしで公開」を許可したエージェントに、承認なしの公開を認める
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
            配信までの猶予 (分)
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
        <fieldset className="dash-form" style={{ border: 0, padding: 0 }}>
          <legend className="dash-small">エージェントが公開した記事をサイトに出すタイミング</legend>
          <label className="dash-row dash-small">
            <input
              type="radio"
              name="agentSitePublish"
              value="after_grace"
              defaultChecked={data.agentSitePublish === 'after_grace'}
            />
            猶予時間のあと (サイトへの公開と配信を同時に行う。既定)
          </label>
          <label className="dash-row dash-small">
            <input
              type="radio"
              name="agentSitePublish"
              value="immediate"
              defaultChecked={data.agentSitePublish === 'immediate'}
            />
            すぐサイトに公開する (ほかのサーバーと RSS への配信は猶予時間のあと)
          </label>
        </fieldset>
        <label
          className="dash-row dash-check"
          title={
            data.instanceAllowsAgentExpedite
              ? undefined
              : 'インスタンスの管理者が、エージェントによる配信の前倒しを許可していません'
          }
        >
          <input
            type="checkbox"
            name="allowAgentExpedite"
            defaultChecked={data.allowAgentExpedite && data.instanceAllowsAgentExpedite}
            disabled={!data.instanceAllowsAgentExpedite}
          />
          <span>
            「配信の前倒し」を許可したエージェントに、配信待ちの記事の今すぐ配信 (deliver_now)
            を認める
          </span>
        </label>
        {!data.instanceAllowsAgentExpedite && (
          <p className="dash-small dash-muted">
            インスタンスの設定で許可されていないため選べません (管理者がサイト設定で変更できます)。
          </p>
        )}
        <fieldset className="dash-form" style={{ border: 0, padding: 0 }}>
          <legend className="dash-small">
            このブログでのエージェントの 1 日 (24 時間) の上限 (空欄はインスタンスの値)
          </legend>
          <p className="dash-small dash-muted">
            インスタンスの上限より厳しくだけできます (0 はエージェントには禁止)。ユーザーごとの上限
            (すべてのエージェントの合計) とあわせて、どちらにも収まる操作だけが通ります。人が Web
            画面で行う操作は数えません。
          </p>
          <div className="dash-row">
            {AGENT_QUOTA_LABELS.map(([kind, label]) => {
              if (kind === 'publishes') return null;
              const field = BLOG_LIMIT_FIELDS[kind];
              return (
                <label key={kind} className="dash-field">
                  {label}
                  <input
                    type="number"
                    name={field}
                    min={0}
                    max={data.instanceDailyLimits[kind]}
                    defaultValue={data[field] ?? ''}
                    placeholder={String(data.instanceDailyLimits[kind])}
                  />
                </label>
              );
            })}
          </div>
          <p className="dash-small dash-muted">
            直近 24 時間 (このブログ・使用 / 適用される上限):{' '}
            {AGENT_QUOTA_LABELS.map(
              ([kind, label]) =>
                `${label} ${usageText(data.usageLast24h[kind], data.effectiveDailyLimits[kind])}`,
            ).join(' ・ ')}
            。公開の上限は上の「1 日 (24 時間) の上限」で、インスタンスの値 (
            {data.instanceDailyLimits.publishes}) を超えた分は使われません。
          </p>
        </fieldset>
        {data.canEdit && (
          <div className="dash-row">
            <button type="submit">保存</button>
          </div>
        )}
      </fieldset>
      <p className="dash-muted dash-small">
        直近 24 時間のエージェント公開と配信の前倒し (合わせて上限に数えます):{' '}
        {data.publishedInLast24h} 件。猶予時間中は配信を取り消せます
        (インスタンスの猶予より短くはなりません)。
        {!data.canEdit && ' 変更できるのはブログの管理者です。'}
      </p>
      {message && <p className="dash-small">{message}</p>}
      <ErrorText error={error} />
    </form>
  );
}
