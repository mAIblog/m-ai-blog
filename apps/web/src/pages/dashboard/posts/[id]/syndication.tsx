import type { PageProps } from 'waku/router';
import { SyndicationPanel } from '../../../../components/editor/syndication-panel.tsx';

export default async function PostSyndicationPage({
  params: { id },
}: PageProps<'/dashboard/posts/[id]/syndication'>) {
  return <SyndicationPanel postId={id} />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
