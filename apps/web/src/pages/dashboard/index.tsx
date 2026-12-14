import { DashboardHome } from '../../components/editor/dashboard-home.tsx';

export default async function DashboardPage() {
  return <DashboardHome />;
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
