import type { ReactNode } from 'react';
import { ApiErrorPanel, load } from '@/components/ui';
import { Nav } from '@/components/nav';
import { admin } from '@/lib/admin';
import { requireSession } from '@/lib/session';
import { logout } from './actions';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: ReactNode }) {
  await requireSession();
  const projects = await load(() => admin.projects());
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="border-b border-neutral-200 p-4 md:w-56 md:shrink-0 md:border-r md:border-b-0 dark:border-neutral-800">
        <div className="mb-4 flex items-center justify-between">
          <span className="font-semibold">OfflineSync</span>
          <form action={logout}>
            <button type="submit" className="text-xs text-neutral-500 underline">
              Sign out
            </button>
          </form>
        </div>
        {projects.ok && <Nav projects={projects.data} />}
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-8">
        {projects.ok ? children : <ApiErrorPanel error={projects.error} />}
      </main>
    </div>
  );
}
