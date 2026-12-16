import type { PageProps } from 'waku/router';
import { ZennImportPanel } from '../../../../components/editor/zenn-import-panel.tsx';

export default async function BlogImportPage({
  params: { blogId },
}: PageProps<'/dashboard/blogs/[blogId]/import'>) {
  return <ZennImportPanel blogId={blogId} />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
