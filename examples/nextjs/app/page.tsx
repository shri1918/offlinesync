import Link from 'next/link';
import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/session';
import { logout } from './actions';
import { Inventory } from './inventory';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const user = await currentUser();
  if (!user) redirect('/login');
  return (
    <>
      <header className="topbar">
        <strong>Inventory</strong>
        <span>
          <span data-testid="user">{user.name}</span> · {user.teamName}
        </span>
        <Link href="/report">Stock report</Link>
        <form action={logout}>
          <button className="link" type="submit">
            Sign out
          </button>
        </form>
      </header>
      {/* Everything inside works offline once loaded; it reads and writes the device's local copy. */}
      <Inventory userId={user.id} teamId={user.teamId} />
    </>
  );
}
