'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/components/action-button';
import { AdminApiError, admin } from '@/lib/admin';
import { endSession, requireSession } from '@/lib/session';

// Server actions are public endpoints: each one checks the session itself (and Next.js checks that the
// request comes from this origin). The admin API audits every change with the dashboard's token.

export async function logout(): Promise<void> {
  await endSession();
  redirect('/login');
}

function field(form: FormData, name: string): string {
  const v = form.get(name);
  if (typeof v !== 'string' || !v) throw new AdminApiError(400, 'BAD_FORM', `Missing ${name}`);
  return v;
}

async function run(
  form: FormData,
  fn: (pid: string) => Promise<string>,
  path: string,
): Promise<ActionResult> {
  await requireSession();
  try {
    const pid = field(form, 'project');
    const message = await fn(pid);
    revalidatePath(`/projects/${encodeURIComponent(pid)}${path}`);
    return { ok: true, message };
  } catch (error) {
    if (error instanceof AdminApiError) return { ok: false, message: `${error.code}: ${error.message}` };
    throw error;
  }
}

const DEVICE_ACTIONS = { revoke: 'Revoked', reactivate: 'Reactivated', resync: 'Resync requested' } as const;

export async function deviceAction(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(
    form,
    async (pid) => {
      const action = field(form, 'action');
      if (!(action in DEVICE_ACTIONS)) throw new AdminApiError(400, 'BAD_FORM', 'Unknown action');
      const a = action as keyof typeof DEVICE_ACTIONS;
      await admin.deviceAction(pid, field(form, 'device'), a);
      return DEVICE_ACTIONS[a];
    },
    '/devices',
  );
}

export async function dismissConflict(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(
    form,
    async (pid) => {
      await admin.dismissConflict(pid, field(form, 'conflict'));
      return 'Dismissed';
    },
    '/conflicts',
  );
}

export async function runGc(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(
    form,
    async (pid) => {
      const r = await admin.gc(pid, {});
      return `Removed ${r.tombstonesRemoved} tombstones (${r.scopesAffected} scopes) and ${r.requestsRemoved} request log entries`;
    },
    '/settings',
  );
}
