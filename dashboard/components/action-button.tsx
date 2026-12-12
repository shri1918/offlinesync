'use client';

import { useActionState, useState } from 'react';

export type ActionResult = { ok: boolean; message: string } | null;

/**
 * A button that runs a server action with hidden fields. With `confirm`, the first click asks for a
 * second one (no browser dialog), so recovery actions are never triggered by a stray click.
 */
export function ActionButton({
  action,
  fields,
  label,
  confirm,
  tone,
}: {
  action: (prev: ActionResult, form: FormData) => Promise<ActionResult>;
  fields: Record<string, string>;
  label: string;
  confirm?: string;
  tone?: 'danger';
}) {
  const [result, run, pending] = useActionState(action, null);
  const [armed, setArmed] = useState(false);
  const cls = `rounded-md border px-2 py-1 text-xs font-medium disabled:opacity-50 ${tone === 'danger' ? 'border-red-300 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950' : 'border-neutral-300 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800'}`;
  return (
    <form action={run} className="inline-flex flex-wrap items-center gap-2" onSubmit={() => setArmed(false)}>
      {Object.entries(fields).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {confirm && !armed ? (
        <button type="button" className={cls} onClick={() => setArmed(true)} disabled={pending}>
          {label}
        </button>
      ) : (
        <>
          <button type="submit" className={cls} disabled={pending}>
            {confirm ? confirm : label}
          </button>
          {confirm && (
            <button
              type="button"
              className="text-xs text-neutral-500 underline"
              onClick={() => setArmed(false)}
            >
              Cancel
            </button>
          )}
        </>
      )}
      {result && (
        <span
          role="status"
          className={`text-xs ${result.ok ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}
        >
          {result.message}
        </span>
      )}
    </form>
  );
}
