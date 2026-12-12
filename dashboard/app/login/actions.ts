'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { loadConfig } from '@/lib/config';
import { startSession } from '@/lib/session';
import { AttemptLimiter, checkPassword } from '@/lib/session-core';

// 10 attempts per client address and 50 overall per 15 minutes (per dashboard process). The overall cap
// matters because X-Forwarded-For can be forged when the dashboard is not behind a trusted proxy.
const perClient = new AttemptLimiter(10, 15 * 60 * 1000);
const overall = new AttemptLimiter(50, 15 * 60 * 1000);

export async function login(_prev: string | null, form: FormData): Promise<string | null> {
  const h = await headers();
  const client = h.get('x-forwarded-for')?.split(',')[0]?.trim() || h.get('x-real-ip') || 'local';
  if (!perClient.allow(client, Date.now()) || !overall.allow('all', Date.now()))
    return 'Too many attempts. Try again in 15 minutes.';
  const password = form.get('password');
  if (typeof password !== 'string' || !checkPassword(password, loadConfig())) return 'Wrong password.';
  await startSession();
  redirect('/');
}
