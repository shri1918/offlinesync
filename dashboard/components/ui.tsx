import Link from 'next/link';
import type { ReactNode } from 'react';
import { AdminApiError } from '@/lib/admin';
import type { Json } from '@/lib/types';

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <h1 className="text-xl font-semibold">{title}</h1>
      {children}
    </div>
  );
}

export function Stat({
  label,
  value,
  href,
  tone,
}: {
  label: string;
  value: number;
  href?: string;
  tone?: 'critical' | 'warning';
}) {
  const toneClass =
    value > 0 && tone === 'critical'
      ? 'text-red-600 dark:text-red-400'
      : value > 0 && tone === 'warning'
        ? 'text-amber-600 dark:text-amber-400'
        : '';
  const body = (
    <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
      <div className="text-sm text-neutral-500">{label}</div>
      <div className={`num mt-1 text-2xl font-semibold ${toneClass}`}>{value.toLocaleString()}</div>
    </div>
  );
  return href ? (
    <Link href={href} className="block hover:opacity-80" aria-label={`${label}: ${value}`}>
      {body}
    </Link>
  ) : (
    body
  );
}

export function Table({ head, children, empty }: { head: string[]; children: ReactNode; empty?: boolean }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
      <table className="w-full text-left text-sm">
        <thead className="bg-neutral-50 text-neutral-500 dark:bg-neutral-900">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-3 py-2 font-medium whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">{children}</tbody>
      </table>
      {empty && <p className="px-3 py-6 text-center text-sm text-neutral-500">Nothing here.</p>}
    </div>
  );
}

export const td = 'px-3 py-2 align-top';

const BADGE: Record<string, string> = {
  active: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
  ok: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
  applied: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
  merged: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
  resolved: 'bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300',
  auto_resolved: 'bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300',
  conflict: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  open: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  rejected: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  revoked: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
};
const ICON: Record<string, string> = { conflict: '⚠', open: '⚠', rejected: '✕', revoked: '✕' };

/** Status shown as icon + word, never color alone. */
export function Badge({ value }: { value: string }) {
  const cls =
    BADGE[value] ??
    (value === 'ok' ? BADGE['ok'] : 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300');
  return (
    <span
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap ${cls}`}
    >
      {ICON[value] && <span aria-hidden>{ICON[value]}</span>}
      {value.replace('_', ' ')}
    </span>
  );
}

export function Mono({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <code className="font-mono text-xs break-all" title={title}>
      {children}
    </code>
  );
}

export function short(id: string | null | undefined, n = 8): string {
  if (!id) return '—';
  return id.length > n + 2 ? `…${id.slice(-n)}` : id;
}

export function JsonView({ value }: { value: Json | undefined }) {
  if (value === null || value === undefined) return <span className="text-neutral-400">—</span>;
  if (value === '(hidden)')
    return (
      <span
        className="text-neutral-500"
        title="Record values are hidden: set admin_show_record_values = true in the project config to show them"
      >
        hidden
      </span>
    );
  return (
    <details>
      <summary className="cursor-pointer text-xs text-neutral-500">show</summary>
      <pre className="mt-1 max-w-md overflow-x-auto rounded bg-neutral-50 p-2 text-xs dark:bg-neutral-900">
        {JSON.stringify(value, null, 2)}
      </pre>
    </details>
  );
}

export function ApiErrorPanel({ error }: { error: unknown }) {
  const message = error instanceof AdminApiError ? error.message : 'Unexpected error';
  const code = error instanceof AdminApiError ? error.code : 'ERROR';
  return (
    <div
      role="alert"
      className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm dark:border-red-900 dark:bg-red-950"
    >
      <p className="font-medium text-red-800 dark:text-red-300">Could not load data ({code})</p>
      <p className="mt-1 text-red-700 dark:text-red-400">{message}</p>
    </div>
  );
}

/** Runs admin API calls for a page; API failures become a panel instead of a hidden production error. */
export async function load<T>(
  fn: () => Promise<T>,
): Promise<{ ok: true; data: T } | { ok: false; error: unknown }> {
  try {
    return { ok: true, data: await fn() };
  } catch (error) {
    if (error instanceof AdminApiError) return { ok: false, error };
    throw error;
  }
}

export function FilterLinks({
  base,
  param,
  current,
  options,
}: {
  base: string;
  param: string;
  current: string;
  options: [string, string][];
}) {
  return (
    <nav className="flex flex-wrap gap-1 text-sm" aria-label="Filter">
      {options.map(([value, label]) => (
        <Link
          key={value}
          href={`${base}?${param}=${value}`}
          aria-current={value === current ? 'page' : undefined}
          className={`rounded-md px-2.5 py-1 ${value === current ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900' : 'text-neutral-600 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800'}`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
