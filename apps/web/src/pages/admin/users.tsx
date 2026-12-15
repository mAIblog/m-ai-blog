import { requestRedirect } from 'waku/router/server';
import { UserAdmin } from '../../components/site/user-admin.tsx';
import { getViewer } from '../../lib/site-server.ts';

export default async function UserAdminPage() {
  const viewer = await getViewer();
  if (!viewer) {
    requestRedirect('/login?next=%2Fadmin%2Fusers');
    return null;
  }
  if (!viewer.isAdmin) {
    return (
      <section>
        <title>ユーザー管理</title>
        <h1 className="page-title">ユーザー管理</h1>
        <p className="muted">この画面はインスタンス管理者だけが使えます。</p>
      </section>
    );
  }
  return (
    <section className="admin">
      <title>ユーザー管理</title>
      <meta name="robots" content="noindex" />
      <h1 className="page-title">ユーザー管理</h1>
      <p className="muted small">
        <a href="/admin/site">サイト設定</a> で登録方式 (招待制 / 承認制 / 公開)
        を切り替えられます。通報への対応は <a href="/admin/moderation">モデレーション</a>{' '}
        で行います。
      </p>
      <UserAdmin viewerId={viewer.userId} />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
