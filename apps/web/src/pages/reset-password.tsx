import { ResetPasswordForm } from '../components/password-reset';

export default async function Page() {
  return (
    <section>
      <title>新しいパスワードの設定</title>
      <meta name="robots" content="noindex" />
      <h1>新しいパスワードの設定</h1>
      <ResetPasswordForm />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'static' } as const;
};
