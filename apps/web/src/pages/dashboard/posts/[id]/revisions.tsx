import type { PageProps } from 'waku/router';
import { RevisionsPanel } from '../../../../components/editor/revisions-panel.tsx';

export default async function PostRevisionsPage({
  params: { id },
}: PageProps<'/dashboard/posts/[id]/revisions'>) {
  return <RevisionsPanel postId={id} />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
