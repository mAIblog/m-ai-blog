import { LegalPage } from '../components/site/legal-page.tsx';

export default async function PrivacyPage() {
  return <LegalPage kind="privacy" />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
