'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import type { Project } from '@/lib/types';

const SECTIONS: [string, string][] = [
  ['', 'Overview'],
  ['/devices', 'Devices'],
  ['/operations', 'Operations'],
  ['/conflicts', 'Conflicts'],
  ['/activity', 'Sync activity'],
  ['/entities', 'Entities'],
  ['/settings', 'Configuration'],
  ['/audit', 'Audit log'],
];

export function Nav({ projects }: { projects: Project[] }) {
  const path = usePathname();
  const router = useRouter();
  const m = /^\/projects\/([^/]+)/.exec(path);
  const pid = m ? decodeURIComponent(m[1]!) : (projects[0]?.id ?? '');
  const base = `/projects/${encodeURIComponent(pid)}`;
  return (
    <nav className="flex flex-col gap-1 text-sm" aria-label="Main">
      {projects.length > 1 && (
        <label className="mb-3 block">
          <span className="mb-1 block text-xs text-neutral-500">Project</span>
          <select
            value={pid}
            onChange={(e) => router.push(`/projects/${encodeURIComponent(e.target.value)}`)}
            className="w-full rounded-md border border-neutral-300 bg-transparent px-2 py-1.5 dark:border-neutral-700"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {projects.length === 1 && (
        <div className="mb-3 truncate text-xs text-neutral-500">{projects[0]!.name}</div>
      )}
      {pid &&
        SECTIONS.map(([suffix, label]) => {
          const href = base + suffix;
          const active = suffix === '' ? path === base : path.startsWith(href);
          return (
            <Link
              key={suffix}
              href={href}
              aria-current={active ? 'page' : undefined}
              className={`rounded-md px-2.5 py-1.5 ${active ? 'bg-neutral-200 font-medium dark:bg-neutral-800' : 'text-neutral-600 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-900'}`}
            >
              {label}
            </Link>
          );
        })}
      <Link
        href="/health"
        aria-current={path === '/health' ? 'page' : undefined}
        className={`mt-4 rounded-md px-2.5 py-1.5 ${path === '/health' ? 'bg-neutral-200 font-medium dark:bg-neutral-800' : 'text-neutral-600 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-900'}`}
      >
        Server health
      </Link>
    </nav>
  );
}
