import { ForgotPasswordForm } from '../components/password-reset';

export default async function Page() {
  return (
    <section>
      <title>パスワードの再設定</title>
      <meta name="robots" content="noindex" />
      <h1>パスワードの再設定</h1>
      <ForgotPasswordForm />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'static' } as const;
};
