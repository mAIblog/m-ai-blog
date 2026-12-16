import type { PageProps } from 'waku/router';
import { FederationPanel } from '../../../../components/editor/federation-panel.tsx';

export default async function BlogFederationPage({
  params: { blogId },
}: PageProps<'/dashboard/blogs/[blogId]/federation'>) {
  return <FederationPanel blogId={blogId} />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
