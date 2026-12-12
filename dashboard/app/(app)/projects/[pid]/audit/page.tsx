import { Time } from '@/components/time';
import { ApiErrorPanel, JsonView, Mono, PageTitle, Table, load, td } from '@/components/ui';
import { admin } from '@/lib/admin';
import { pidOf, type PageProps } from '@/lib/params';

export const dynamic = 'force-dynamic';

export default async function Audit(props: PageProps) {
  const pid = await pidOf(props);
  const res = await load(() => admin.audit(pid));
  if (!res.ok) return <ApiErrorPanel error={res.error} />;
  const rows = res.data;
  return (
    <>
      <PageTitle title="Audit log" />
      <p className="mb-4 max-w-3xl text-sm text-neutral-500">
        Administrator actions (revocations, resyncs, dismissed conflicts, cleanups — from this dashboard or
        the admin API) and refused attempts to use a device id that belongs to another user. Newest first,
        latest 200.
      </p>
      <Table head={['Time', 'Action', 'Actor', 'Target', 'Details']} empty={rows.length === 0}>
        {rows.map((e) => (
          <tr key={String(e.id)} data-testid="audit-row">
            <td className={td}>
              <Time iso={e.at} />
            </td>
            <td className={td}>
              <Mono>{e.action}</Mono>
            </td>
            <td className={td}>
              {e.actor_type}: <Mono>{e.actor}</Mono>
            </td>
            <td className={td}>{e.target ? <Mono>{e.target}</Mono> : '—'}</td>
            <td className={td}>
              <JsonView value={e.details} />
            </td>
          </tr>
        ))}
      </Table>
    </>
  );
}
