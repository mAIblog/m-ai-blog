'use client';

import type { ReactNode } from 'react';
import { Link } from 'waku';
import { api } from './api.ts';
import { useResource } from './hooks.ts';
import { authClient } from '../../lib/auth-client.ts';

interface Me {
  user: { id: string; name: string; email: string };
}

/** Client-side login guard: /api/me answers 401 without a session, which redirects to /login. */
export function DashboardShell({ children }: { children: ReactNode }) {
  const me = useResource('me', () => api<Me>('/api/me'));

  if (!me.data) {
    return (
      <div className="dash">
        <p className="dash-muted">{me.error ? `読み込めませんでした: ${me.error}` : '確認中…'}</p>
      </div>
    );
  }

  return (
    <div className="dash">
      <div className="dash-bar">
        <nav aria-label="ダッシュボード">
          <Link to="/dashboard">
            <strong>ダッシュボード</strong>
          </Link>
          <Link to="/dashboard/agents">接続中のエージェント</Link>
        </nav>
        <div className="dash-row dash-small">
          <span className="dash-muted">{me.data.user.name}</span>
          <button
            type="button"
            onClick={() =>
              void authClient.signOut().then(() => {
                window.location.assign(
                  `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`,
                );
              })
            }
          >
            ログアウト
          </button>
        </div>
      </div>
      {children}
    </div>
  );
}
