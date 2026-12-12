import { Time } from '@/components/time';
import { ApiErrorPanel, Badge, Mono, PageTitle, Table, load, short, td } from '@/components/ui';
import { admin } from '@/lib/admin';
import { pidOf, type PageProps } from '@/lib/params';

export const dynamic = 'force-dynamic';

export default async function Activity(props: PageProps) {
  const pid = await pidOf(props);
  const res = await load(() => admin.activity(pid));
  if (!res.ok) return <ApiErrorPanel error={res.error} />;
  const rows = res.data;
  return (
    <>
      <PageTitle title="Sync activity" />
      <p className="mb-4 max-w-3xl text-sm text-neutral-500">
        Every push and pull request, newest first (latest 200). The request id matches the server’s log lines.
      </p>
      <Table
        head={[
          'Time',
          'Kind',
          'Outcome',
          'Scope',
          'Operations',
          'Changes',
          'Duration',
          'Device / user',
          'Request id',
        ]}
        empty={rows.length === 0}
      >
        {rows.map((r) => (
          <tr key={String(r.id)} data-testid="request-row">
            <td className={td}>
              <Time iso={r.at} />
            </td>
            <td className={td}>{r.kind}</td>
            <td className={td}>
              <Badge value={r.outcome} />
            </td>
            <td className={td}>{r.scope_id ? <Mono>{r.scope_id}</Mono> : '—'}</td>
            <td className={`${td} num text-right`}>{r.op_count ?? '—'}</td>
            <td className={`${td} num text-right`}>{r.change_count ?? '—'}</td>
            <td className={`${td} num text-right`}>{r.duration_ms !== null ? `${r.duration_ms} ms` : '—'}</td>
            <td className={td}>
              <Mono title={r.device_id ?? ''}>{short(r.device_id)}</Mono>
              <div className="text-xs text-neutral-500">{r.principal ?? ''}</div>
            </td>
            <td className={td}>
              <Mono>{r.request_id ?? '—'}</Mono>
            </td>
          </tr>
        ))}
      </Table>
    </>
  );
}
