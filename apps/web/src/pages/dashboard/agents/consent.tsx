import { ConsentForm } from '../../../components/editor/consent-form.tsx';
import { requestUrl } from '../../../lib/site-server.ts';

export default async function AgentConsentPage() {
  const handle = requestUrl().searchParams.get('handle') ?? '';
  return (
    <>
      <title>エージェントの接続を確認</title>
      <ConsentForm handle={handle} />
    </>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
