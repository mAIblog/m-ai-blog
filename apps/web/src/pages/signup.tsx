import { AuthForm } from '../components/auth-form';

export default async function SignupPage() {
  return (
    <section>
      <h1>新規登録</h1>
      <AuthForm mode="signup" />
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'static' } as const;
};
