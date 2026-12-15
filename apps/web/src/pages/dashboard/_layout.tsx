import type { ReactNode } from 'react';
import { getRequest, requestRedirect } from 'waku/router/server';
import { DashboardShell } from '../../components/editor/dashboard-shell.tsx';
import { hasSessionCookie } from '../../components/editor/session-cookie.ts';
import { pluginRuntimeOf } from '@m-ai-blog/server';
import { getServices } from '../../lib/site-server.ts';
import '../../components/editor/dashboard.css';

// Server-side guard: without a session cookie go straight to /login. The cookie is
// validated by DashboardShell (/api/me), which also redirects on 401.
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  if (!hasSessionCookie(getRequest().headers.get('cookie'))) {
    requestRedirect('/login?next=%2Fdashboard');
    return null;
  }
  const services = getServices();
  const zennImport = (await pluginRuntimeOf(services)?.isEnabled('zenn-import')) ?? false;
  return (
    <>
      <title>ダッシュボード</title>
      <DashboardShell
        federation={services.follows.federationEnabled}
        translations={services.context.translations !== null}
        zennImport={zennImport}
      >
        {children}
      </DashboardShell>
    </>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
