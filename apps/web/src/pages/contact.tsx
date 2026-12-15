import { requestNotFound } from 'waku/router/server';
import { ContactPage } from '../components/site/contact-page.tsx';
import { getServices } from '../lib/site-server.ts';

export default async function InstanceContactPage() {
  const form = await getServices().contact.getPublicInstanceForm();
  if (!form) {
    requestNotFound();
    return null;
  }
  return <ContactPage form={form} />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
