'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { db } from '@/lib/db';
import { currentUser, signIn, signOut } from '@/lib/session';

export async function login(form: FormData): Promise<void> {
  const id = form.get('user');
  if (typeof id !== 'string') redirect('/login?error=unknown-user');
  const { rowCount } = await db().query('SELECT 1 FROM app_users WHERE id = $1', [id]);
  if (!rowCount) redirect('/login?error=unknown-user');
  await signIn(id);
  redirect('/');
}

export async function logout(): Promise<void> {
  await signOut();
  redirect('/login');
}

/**
 * An ordinary server-side write by the existing app, straight to its own table. The OfflineSync trigger
 * on `items` records it, and devices receive it on their next pull, with conflict detection against any
 * offline edits of the same fields.
 */
export async function restockLowItems(): Promise<void> {
  const user = await currentUser();
  if (!user) redirect('/login');
  await db().query('UPDATE items SET quantity = quantity + 10 WHERE team_id = $1 AND quantity < 5', [
    user.teamId,
  ]);
  revalidatePath('/report');
}
