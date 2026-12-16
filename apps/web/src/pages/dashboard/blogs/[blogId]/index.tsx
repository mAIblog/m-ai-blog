import type { PageProps } from 'waku/router';
import { BlogDashboard } from '../../../../components/editor/blog-dashboard.tsx';

export default async function BlogDashboardPage({
  params: { blogId },
}: PageProps<'/dashboard/blogs/[blogId]'>) {
  return <BlogDashboard blogId={blogId} />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
