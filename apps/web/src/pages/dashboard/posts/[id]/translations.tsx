import type { PageProps } from 'waku/router';
import { TranslationPanel } from '../../../../components/editor/translation-panel.tsx';

export default async function PostTranslationsPage({
  params: { id },
}: PageProps<'/dashboard/posts/[id]/translations'>) {
  return <TranslationPanel postId={id} />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
