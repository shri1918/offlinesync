import { redirect } from 'next/navigation';
import { ApiErrorPanel, load } from '@/components/ui';
import { admin } from '@/lib/admin';

export default async function Home() {
  const projects = await load(() => admin.projects());
  if (!projects.ok) return <ApiErrorPanel error={projects.error} />;
  const first = projects.data[0];
  if (!first) return <p>The server has no projects configured.</p>;
  redirect(`/projects/${encodeURIComponent(first.id)}`);
}
