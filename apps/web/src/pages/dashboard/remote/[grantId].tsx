import type { PageProps } from 'waku/router';
import { RemoteEditor } from '../../../components/editor/remote-editor.tsx';

export default async function RemoteEditPage({
  params: { grantId },
}: PageProps<'/dashboard/remote/[grantId]'>) {
  return <RemoteEditor grantId={grantId} />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
