'use client';

import { useState } from 'react';
import { api } from './api.ts';
import { SCOPE_LABELS } from './agent-scopes.ts';
import { useResource } from './hooks.ts';
import { ROLE_LABELS } from './dashboard-home.tsx';
import type { AgentScope, ConsentJson } from './types.ts';
import { ErrorText } from './ui.tsx';

/**
 * OAuth consent for an agent (MCP client). The form posts natively to /oauth/authorize, which
 * answers with a redirect back to the client.
 */
export function ConsentForm({ handle }: { handle: string }) {
  const consent = useResource(`consent:${handle}`, () =>
    api<ConsentJson>(`/api/agents/consent/${encodeURIComponent(handle)}`),
  );
  const [publish, setPublish] = useState(false);
  const [expedite, setExpedite] = useState(false);
  const data = consent.data;
  if (!data) {
    return consent.error ? (
      <>
        <h1>接続の確認</h1>
        <ErrorText error="この同意リクエストは見つからないか、期限が切れています。エージェントからもう一度接続してください。" />
      </>
    ) : (
      <p className="dash-muted">読み込み中…</p>
    );
  }
  const defaults = new Set<AgentScope>(data.defaultScopes);
  const requested = new Set<AgentScope>(data.requestedScopes);

  return (
    <form method="post" action="/oauth/authorize" className="dash-form consent">
      <input type="hidden" name="handle" value={handle} />
      <h1>「{data.client.name}」がブログへのアクセスを求めています</h1>
      <p className="dash-small dash-muted">
        認可後の戻り先: <strong>{data.client.redirectHost}</strong>
        {data.client.redirectIsLoopback ? ' (この端末上のアプリ)' : ''}
        {data.client.uri && (
          <>
            {' '}
            ・ 提供元:{' '}
            <a href={data.client.uri} target="_blank" rel="noreferrer">
              {data.client.domain ?? data.client.uri}
            </a>
          </>
        )}
      </p>
      <p className="dash-notice dash-small">
        名前はエージェント自身が名乗ったもので、確認されていません。心当たりがなければ拒否してください。
      </p>

      <fieldset className="dash-panel">
        <legend>許可する操作</legend>
        {data.scopes.map((scope) => {
          const info = SCOPE_LABELS[scope];
          const required = scope === 'posts:read';
          const isPublish = scope === 'posts:publish';
          const isExpedite = scope === 'posts:expedite';
          return (
            <label key={scope} className="consent-scope">
              <input
                type="checkbox"
                name="scope"
                value={scope}
                defaultChecked={required || defaults.has(scope)}
                disabled={required}
                onChange={
                  isPublish
                    ? (e) => setPublish(e.target.checked)
                    : isExpedite
                      ? (e) => setExpedite(e.target.checked)
                      : undefined
                }
              />
              <span>
                <strong>{info.label}</strong>
                {requested.has(scope) ? '' : ' (エージェントは要求していません)'}
                <span className="dash-small dash-muted"> {info.description}</span>
              </span>
            </label>
          );
        })}
        {publish && (
          <p className="dash-error dash-small" role="alert">
            「承認なしで公開」を許可すると、ブログのエージェント公開ポリシーで有効にした場合に限り、
            このエージェントがあなたの確認なしに記事を公開できます (配信は猶予時間のあと)。
          </p>
        )}
        {expedite && (
          <p className="dash-error dash-small" role="alert">
            「配信の前倒し」を許可すると、インスタンスとブログで許可されている場合に限り、
            このエージェントが配信待ちの記事を猶予時間を待たずにほかのサーバーへ配信できます。配信は取り消せません。
          </p>
        )}
      </fieldset>

      <fieldset className="dash-panel">
        <legend>対象のブログ</legend>
        {data.blogs.length === 0 && <p className="dash-muted">ブログがありません。</p>}
        {data.blogs.map((blog, index) => (
          <label key={blog.id} className="consent-scope">
            <input type="checkbox" name="blog_id" value={blog.id} defaultChecked={index === 0} />
            <span>
              <strong>{blog.title}</strong>{' '}
              <span className="dash-small dash-muted">
                @{blog.handle} ・ {ROLE_LABELS[blog.role]}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="dash-row">
        <button type="submit" name="decision" value="approve" className="dash-primary">
          許可する
        </button>
        <button type="submit" name="decision" value="deny" formNoValidate>
          拒否する
        </button>
      </div>
    </form>
  );
}
