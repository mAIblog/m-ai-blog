import { AgentsPage } from '../../../components/editor/agents-page.tsx';

export default async function DashboardAgentsPage() {
  return <AgentsPage />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
