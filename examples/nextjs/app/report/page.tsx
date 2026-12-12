// A server-rendered page of the existing app that reads its own table directly — including the internal
// unit_cost column that is never synced. Edits made on devices (also offline ones, once they sync) show up
// here because they land in the same table.
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/session';
import { restockLowItems } from '../actions';

export const dynamic = 'force-dynamic';

interface Row {
  id: string;
  name: string;
  quantity: number;
  location: string | null;
  checked: boolean;
  unit_cost: string | null;
}

export default async function Report() {
  const user = await currentUser();
  if (!user) redirect('/login');
  const { rows } = await db().query<Row>(
    'SELECT id, name, quantity, location, checked, unit_cost FROM items WHERE team_id = $1 ORDER BY name',
    [user.teamId],
  );
  const value = rows.reduce((sum, r) => sum + r.quantity * Number(r.unit_cost ?? 0), 0);
  return (
    <main>
      <p>
        <Link href="/">← Back to inventory</Link>
      </p>
      <h1>Stock report — {user.teamName}</h1>
      <p className="muted">Rendered on the server from the app’s own database.</p>
      <table data-testid="report">
        <thead>
          <tr>
            <th>Item</th>
            <th>Qty</th>
            <th>Location</th>
            <th>Counted</th>
            <th>Unit cost (internal)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.name}</td>
              <td>{r.quantity}</td>
              <td>{r.location ?? '—'}</td>
              <td>{r.checked ? 'yes' : 'no'}</td>
              <td>{r.unit_cost ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Stock value: <strong>{value.toFixed(2)}</strong>
      </p>
      <form action={restockLowItems}>
        <button type="submit">Restock items below 5 (+10)</button>
      </form>
    </main>
  );
}
