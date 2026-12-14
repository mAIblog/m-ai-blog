import { requestRedirect } from 'waku/router/server';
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
  const [site, themes, revisionDisplay] = await Promise.all([
    services.site.getSite(),
    services.themes.list(viewer.principal),
    services.settings.getInstanceRevisionDisplay(),
  ]);
  return (
    <section className="admin">
      <title>サイト設定</title>
      <meta name="robots" content="noindex" />
      <h1 className="page-title">サイト設定</h1>
      <SiteAdmin site={site} themes={themes} revisionDisplay={revisionDisplay} />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
