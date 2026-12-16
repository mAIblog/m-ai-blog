'use client';

import type { ReactNode } from 'react';
import { Link } from 'waku';
import { api } from './api.ts';
import { FederationContext } from './federation-context.ts';
import { TranslationsContext } from './translations-context.ts';
import { ZennImportContext } from './zenn-import-context.ts';
import { FencePluginsContext } from './fence-plugins-context.ts';
import type { ClientFencePlugin } from './fence-plugins.ts';
import { useResource } from './hooks.ts';
import { authClient } from '../../lib/auth-client.ts';

interface Me {
  user: {
    id: string;
    name: string;
    email: string;
    role?: 'admin' | 'member';
    status?: 'active' | 'pending' | 'suspended';
  };
}

function signOutButton() {
  return (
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
  );
}

/** Client-side login guard: /api/me answers 401 without a session, which redirects to /login. */
export function DashboardShell({
  children,
  federation = false,
  translations = false,
  zennImport = false,
  fencePlugins = [],
}: {
  children: ReactNode;
  federation?: boolean;
  translations?: boolean;
  zennImport?: boolean;
  fencePlugins?: readonly ClientFencePlugin[];
}) {
  const me = useResource('me', () => api<Me>('/api/me'));

  if (!me.data) {
    return (
      <div className="dash">
        <p className="dash-muted">{me.error ? `読み込めませんでした: ${me.error}` : '確認中…'}</p>
      </div>
    );
  }

  const status = me.data.user.status ?? 'active';
  if (status !== 'active') {
    return (
      <div className="dash">
        <section className="dash-panel">
          <h1>{status === 'pending' ? '承認待ちです' : 'アカウントは停止されています'}</h1>
          <p className="dash-muted">
            {status === 'pending'
              ? 'このサイトは承認制です。管理者が登録を承認すると使えるようになります。'
              : '詳しくはサイトの管理者に問い合わせてください。'}
          </p>
          <div className="dash-row dash-small">
            <span className="dash-muted">{me.data.user.email}</span>
            {signOutButton()}
          </div>
        </section>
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
          {me.data.user.role === 'admin' && <a href="/admin/users">ユーザー管理</a>}
        </nav>
        <div className="dash-row dash-small">
          <span className="dash-muted">{me.data.user.name}</span>
          {signOutButton()}
        </div>
      </div>
      <FederationContext value={federation}>
        <TranslationsContext value={translations}>
          <ZennImportContext value={zennImport}>
            <FencePluginsContext value={fencePlugins}>{children}</FencePluginsContext>
          </ZennImportContext>
        </TranslationsContext>
      </FederationContext>
    </div>
  );
}
