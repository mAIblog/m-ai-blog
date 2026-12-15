import { AccountSettings } from '../components/account-settings';

export default async function AccountPage() {
  return (
    <section className="admin">
      <title>アカウント設定</title>
      <meta name="robots" content="noindex" />
      <h1 className="page-title">アカウント設定</h1>
      <p className="page-lead">
        メールアドレス、ログイン方法 (パスワード・GitHub・パスキー)、アカウントの削除。
      </p>
      <AccountSettings />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'static' } as const;
};
