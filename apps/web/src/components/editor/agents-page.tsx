'use client';

import { useState } from 'react';
import { api, errorMessage } from './api.ts';
import { AGENT_QUOTA_LABELS, usageText } from './agent-quotas.ts';
import { scopeLabel } from './agent-scopes.ts';
import { formatDateTime } from './format.ts';
import { useResource } from './hooks.ts';
import type { AgentConnectionJson, AgentUsageJson, MyBlogJson } from './types.ts';
import { ErrorText } from './ui.tsx';

/** Connected agents (OAuth grants) with revoke, plus setup instructions. */
export function AgentsPage() {
  const connections = useResource('agent-connections', () =>
    api<{ connections: AgentConnectionJson[] }>('/api/agents/connections'),
  );
  const blogs = useResource('my-blogs', () => api<{ blogs: MyBlogJson[] }>('/api/blogs'));
  const usage = useResource('agent-usage', () => api<AgentUsageJson>('/api/agents/usage'));
  const [error, setError] = useState<string | null>(null);
  const blogName = (id: string) =>
    blogs.data?.blogs.find((b) => b.blog.id === id)?.blog.title ?? id;
  const mcpUrl = typeof window === 'undefined' ? '/mcp' : `${window.location.origin}/mcp`;

  const revoke = async (c: AgentConnectionJson) => {
    if (
      !window.confirm(
        `「${c.clientName}」の接続を解除しますか? 発行済みのトークンはすぐ使えなくなります。`,
      )
    ) {
      return;
    }
    setError(null);
    try {
      await api(`/api/agents/connections/${encodeURIComponent(c.grantId)}`, { method: 'DELETE' });
      await Promise.all([connections.reload(), usage.reload()]);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const list = connections.data?.connections ?? [];
  return (
    <>
      <h1>接続中のエージェント</h1>
      <ErrorText error={connections.error ?? error} />
      {usage.data && <UsagePanel usage={usage.data} />}
      {connections.data && list.length === 0 && (
        <p className="dash-muted">接続しているエージェントはありません。</p>
      )}
      {list.length > 0 && (
        <ul className="dash-list">
          {list.map((c) => (
            <li key={c.grantId}>
              <div>
                <strong>{c.clientName}</strong>
                <span className="dash-small dash-muted">
                  {c.redirectHost ? `${c.redirectHost} ・ ` : ''}接続 {formatDateTime(c.createdAt)}
                  {c.expiresAt ? ` ・ 期限 ${formatDateTime(c.expiresAt)}` : ''}
                </span>
                <span className="dash-small">
                  ブログ: {c.blogIds.map(blogName).join(', ') || '(なし)'}
                </span>
                {usage.data?.byClient[c.clientId] && (
                  <span className="dash-small dash-muted">
                    直近 24 時間:{' '}
                    {AGENT_QUOTA_LABELS.filter(([kind]) => usage.data?.byClient[c.clientId]?.[kind])
                      .map(
                        ([kind, label]) => `${label} ${usage.data?.byClient[c.clientId]?.[kind]}`,
                      )
                      .join(' ・ ')}
                  </span>
                )}
                <span className="dash-row dash-small">
                  {c.scopes.map((s) => (
                    <span key={s} className="dash-badge" data-scope={s}>
                      {scopeLabel(s)}
                    </span>
                  ))}
                </span>
              </div>
              <button type="button" onClick={() => void revoke(c)}>
                接続を解除
              </button>
            </li>
          ))}
        </ul>
      )}

      <section className="dash-panel">
        <h2>エージェントをつなぐ</h2>
        <p className="dash-small">
          MCP (Streamable HTTP) に対応したエージェントから次の URL を登録すると、ブラウザで
          このページの同意画面が開きます。
        </p>
        <pre className="dash-code">{mcpUrl}</pre>
        <p className="dash-small">Claude Code の場合:</p>
        <pre className="dash-code">{`claude mcp add --transport http m-ai-blog ${mcpUrl}`}</pre>
        <p className="dash-muted dash-small">
          追加後に Claude Code で /mcp を開き、m-ai-blog の Authenticate を選ぶと認可が始まります。
        </p>
      </section>
    </>
  );
}

/** Today's usage (rolling 24 hours) of all the user's agents against the instance limits. */
function UsagePanel({ usage }: { usage: AgentUsageJson }) {
  return (
    <section className="dash-panel">
      <h2>今日の使用量 (直近 {usage.windowHours} 時間)</h2>
      <p className="dash-small dash-muted">
        すべてのエージェントの合計です。上限に達すると、エージェントには待つべき秒数つきのエラーが返ります。Web
        画面からのあなた自身の操作は数えず、制限もしません。
      </p>
      <table className="dash-table">
        <thead>
          <tr>
            <th scope="col">操作</th>
            <th scope="col">使用 / 上限</th>
            <th scope="col">次に枠が空く時刻</th>
          </tr>
        </thead>
        <tbody>
          {AGENT_QUOTA_LABELS.map(([kind, label]) => {
            const limit = usage.limits[kind];
            const used = usage.used[kind];
            const next = usage.nextReleaseAt[kind];
            return (
              <tr key={kind} data-full={limit > 0 && used >= limit ? 'true' : undefined}>
                <td>{label}</td>
                <td>
                  {usageText(used, limit)}
                  {limit > 0 && used >= limit && <strong> 上限</strong>}
                </td>
                <td className="dash-muted">{next && used > 0 ? formatDateTime(next) : '-'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="dash-small dash-muted">
        上限はインスタンスの管理者がサイト設定で決めます。ブログの管理者は、ブログ設定の「エージェント」でそれより厳しくできます。ほかに、接続ごとにツール呼び出しは
        1 分あたり 60 回、書き込みは 10 回までです。
      </p>
    </section>
  );
}
