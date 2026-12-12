// The example app's existing login: an HMAC-signed cookie holding the user id. Whatever your app uses
// (NextAuth/Auth.js, Clerk, a custom session) works the same way: /api/sync-token asks it who is signed in.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { db } from './db';
import { sessionSecret } from './secrets';

const COOKIE = 'inventory_session';

export interface User {
  id: string;
  name: string;
  teamId: string;
  teamName: string;
}

const mac = (value: string): string =>
  createHmac('sha256', sessionSecret()).update(value).digest('base64url');

export async function signIn(userId: string): Promise<void> {
  const value = `${userId}.${mac(userId)}`;
  (await cookies()).set(COOKIE, value, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' && process.env['ALLOW_INSECURE_COOKIES'] !== '1',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
}

export async function signOut(): Promise<void> {
  (await cookies()).delete(COOKIE);
}

/** The signed-in user, looked up on every request so removed users and team changes take effect. */
export async function currentUser(): Promise<User | null> {
  const raw = (await cookies()).get(COOKIE)?.value;
  if (!raw) return null;
  const dot = raw.lastIndexOf('.');
  const id = raw.slice(0, dot);
  const given = Buffer.from(raw.slice(dot + 1));
  const expected = Buffer.from(mac(id));
  if (dot <= 0 || given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const { rows } = await db().query<User>(
    `SELECT u.id, u.name, u.team_id AS "teamId", t.name AS "teamName"
       FROM app_users u JOIN teams t ON t.id = u.team_id WHERE u.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}
