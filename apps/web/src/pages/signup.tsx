import { AuthForm } from '../components/auth-form';
import { getServices } from '../lib/site-server.ts';

export default async function SignupPage() {
  const site = await getServices().site.getSite();
  return (
    <section>
      <h1>新規登録</h1>
      <AuthForm mode="signup" legal={site.legal} />
    </section>
  );
}

export const getConfig = async () => {
  // Dynamic so the links to the terms and privacy policy follow the admin's settings.
  return { render: 'dynamic' } as const;
};
