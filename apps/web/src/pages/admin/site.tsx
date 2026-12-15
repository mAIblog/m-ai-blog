import { requestRedirect } from 'waku/router/server';
import { RegistrationPanel } from '../../components/site/registration-panel.tsx';
import { SiteAdmin } from '../../components/site/site-admin.tsx';
import { getServices, getViewer } from '../../lib/site-server.ts';

export default async function SiteAdminPage() {
  const viewer = await getViewer();
  if (!viewer) {
    requestRedirect('/login');
    return null;
  }
  if (!viewer.isAdmin) {
    return (
      <section>
        <title>サイト設定</title>
        <h1 className="page-title">サイト設定</h1>
        <p className="muted">この画面はインスタンス管理者だけが使えます。</p>
      </section>
    );
  }
  const services = getServices();
  const [site, themes, revisionDisplay, registrationMode, general] = await Promise.all([
    services.site.getSite(),
    services.themes.list(viewer.principal),
    services.settings.getInstanceRevisionDisplay(),
    services.registration.getMode(),
    services.settings.getInstanceGeneral(),
  ]);
  return (
    <section className="admin">
      <title>サイト設定</title>
      <meta name="robots" content="noindex" />
      <h1 className="page-title">サイト設定</h1>
      <p className="muted small">
        <a href="/admin/users">ユーザー管理 (承認待ち・招待リンク)</a>
      </p>
      <SiteAdmin
        site={site}
        themes={themes}
        revisionDisplay={revisionDisplay}
        publishGraceMinutes={general.publishGraceMinutes}
        allowAgentExpedite={general.allowAgentExpedite}
        agentDailyLimits={general.agentDailyLimits}
      />
      <RegistrationPanel initial={registrationMode} />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
