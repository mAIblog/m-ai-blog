import { LegalPage } from '../components/site/legal-page.tsx';

export default async function TermsPage() {
  return <LegalPage kind="terms" />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
