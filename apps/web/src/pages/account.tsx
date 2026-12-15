import { AccountSettings } from '../components/account-settings';

export default async function AccountPage() {
  return (
    <section className="admin">
      <title>アカウント設定</title>
      <meta name="robots" content="noindex" />
      <h1 className="page-title">アカウント設定</h1>
      <p className="page-lead">メールアドレスと、ログイン方法 (パスワード・GitHub・パスキー)。</p>
      <AccountSettings />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'static' } as const;
};
