import type { PageProps } from 'waku/router';
import { ReviewPanel } from '../../../../components/editor/review-panel.tsx';

export default async function PostReviewPage({
  params: { id },
}: PageProps<'/dashboard/posts/[id]/review'>) {
  return <ReviewPanel postId={id} />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
