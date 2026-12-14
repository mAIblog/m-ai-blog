'use client';

import { useState } from 'react';
import { api, errorMessage } from './api.ts';
import { scopeLabel } from './agent-scopes.ts';
import { formatDateTime } from './format.ts';
import { useResource } from './hooks.ts';
import type { AgentConnectionJson, MyBlogJson } from './types.ts';
import { ErrorText } from './ui.tsx';

/** Connected agents (OAuth grants) with revoke, plus setup instructions. */
export function AgentsPage() {
  const connections = useResource('agent-connections', () =>
    api<{ connections: AgentConnectionJson[] }>('/api/agents/connections'),
  );
  const blogs = useResource('my-blogs', () => api<{ blogs: MyBlogJson[] }>('/api/blogs'));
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
      await connections.reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const list = connections.data?.connections ?? [];
  return (
    <>
      <h1>接続中のエージェント</h1>
      <ErrorText error={connections.error ?? error} />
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
