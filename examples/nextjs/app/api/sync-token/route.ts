// Issues a short-lived token for the OfflineSync server to the signed-in user. This is the only
// OfflineSync-specific server code the app needs: the server trusts what this token says, so the app
// decides here which scopes (teams) the user may sync.
import { NextResponse } from 'next/server';
import { signHs256 } from '@/lib/jwt';
import { syncJwtSecret } from '@/lib/secrets';
import { currentUser } from '@/lib/session';

export const dynamic = 'force-dynamic';
const LIFETIME_S = 5 * 60;

export async function GET(): Promise<NextResponse> {
  const user = await currentUser();
  if (!user)
    return NextResponse.json(
      { error: 'not signed in' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  const now = Math.floor(Date.now() / 1000);
  const token = signHs256(
    {
      iss: 'inventory-app',
      aud: 'offlinesync',
      sub: user.id,
      iat: now,
      exp: now + LIFETIME_S,
      offlinesync_scopes: { [`team:${user.teamId}`]: 'readwrite' },
    },
    syncJwtSecret(),
  );
  return NextResponse.json(
    { token, expiresAt: (now + LIFETIME_S) * 1000 },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
