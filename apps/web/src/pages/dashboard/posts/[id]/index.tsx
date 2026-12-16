import type { PageProps } from 'waku/router';
import { PostEditor } from '../../../../components/editor/post-editor.tsx';

export default async function PostEditorPage({
  params: { id },
}: PageProps<'/dashboard/posts/[id]'>) {
  return <PostEditor postId={id} />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
