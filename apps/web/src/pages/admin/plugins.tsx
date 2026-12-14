import { pluginRuntimeOf } from '@m-ai-blog/server';
import { requestRedirect } from 'waku/router/server';
import { PluginAdmin } from '../../components/site/plugin-admin.tsx';
import { getServices, getViewer } from '../../lib/site-server.ts';

export default async function PluginAdminPage() {
  const viewer = await getViewer();
  if (!viewer) {
    requestRedirect('/login?next=%2Fadmin%2Fplugins');
    return null;
  }
  if (!viewer.isAdmin) {
    return (
      <section>
        <title>プラグイン</title>
        <h1 className="page-title">プラグイン</h1>
        <p className="muted">この画面はインスタンス管理者だけが使えます。</p>
      </section>
    );
  }
  const runtime = pluginRuntimeOf(getServices());
  const plugins = runtime ? await runtime.describe() : [];
  return (
    <section className="admin">
      <title>プラグイン</title>
      <meta name="robots" content="noindex" />
      <h1 className="page-title">プラグイン</h1>
      <p className="muted small">
        ビルド時に <code>mai.config.ts</code> で組み込んだプラグインの有効 / 無効と設定。
        <a href="/admin/site">サイト設定</a> ・ <a href="/admin/users">ユーザー管理</a>
      </p>
      <PluginAdmin plugins={plugins} />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
