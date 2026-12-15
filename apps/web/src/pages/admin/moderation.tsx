import { requestRedirect } from 'waku/router/server';
import { ModerationAdmin } from '../../components/site/moderation-admin.tsx';
import { getViewer } from '../../lib/site-server.ts';

export default async function ModerationAdminPage() {
  const viewer = await getViewer();
  if (!viewer) {
    requestRedirect('/login?next=%2Fadmin%2Fmoderation');
    return null;
  }
  if (!viewer.isAdmin) {
    return (
      <section>
        <title>モデレーション</title>
        <h1 className="page-title">モデレーション</h1>
        <p className="muted">この画面はインスタンス管理者だけが使えます。</p>
      </section>
    );
  }
  return (
    <section className="admin">
      <title>モデレーション</title>
      <meta name="robots" content="noindex" />
      <h1 className="page-title">モデレーション</h1>
      <p className="muted small">
        利用者からの通報と、インスタンス全体でブロックするサーバーを管理します。
        <a href="/admin/users">ユーザー管理</a> ・ <a href="/admin/site">サイト設定</a>
      </p>
      <ModerationAdmin />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
