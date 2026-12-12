import { createHash } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { loadConfig, type DashboardConfig } from './config';
import { SESSION_TTL_MS, signSession, verifySession } from './session-core';

const COOKIE = 'osd_session';

/** Sessions are bound to the current password: changing it signs every browser out. */
function sessionKey(cfg: DashboardConfig): string {
  const pw =
    cfg.passwordSha256?.toLowerCase() ??
    createHash('sha256')
      .update(cfg.password ?? '')
      .digest('hex');
  return `${cfg.sessionSecret}:${pw}`;
}

export async function hasSession(): Promise<boolean> {
  const cfg = loadConfig();
  return verifySession((await cookies()).get(COOKIE)?.value, sessionKey(cfg), Date.now());
}

/** Every page and every server action calls this first: actions are separate endpoints. */
export async function requireSession(): Promise<void> {
  if (!(await hasSession())) redirect('/login');
}

export async function startSession(): Promise<void> {
  const cfg = loadConfig();
  (await cookies()).set(COOKIE, signSession(sessionKey(cfg), Date.now()), {
    httpOnly: true,
    sameSite: 'strict',
    secure: cfg.secureCookies,
    path: '/',
    maxAge: SESSION_TTL_MS / 1000,
  });
}

export async function endSession(): Promise<void> {
  (await cookies()).delete(COOKIE);
}
