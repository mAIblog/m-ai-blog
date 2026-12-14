import { AuthForm } from '../components/auth-form';

export default async function LoginPage() {
  return (
    <section>
      <h1>ログイン</h1>
      <AuthForm mode="login" />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'static' } as const;
};
