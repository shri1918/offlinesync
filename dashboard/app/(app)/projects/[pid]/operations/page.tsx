import { Time } from '@/components/time';
import {
  ApiErrorPanel,
  Badge,
  FilterLinks,
  JsonView,
  Mono,
  PageTitle,
  Table,
  load,
  short,
  td,
} from '@/components/ui';
import { admin } from '@/lib/admin';
import { param, pidOf, type PageProps } from '@/lib/params';

export const dynamic = 'force-dynamic';
const STATUSES = ['problems', 'rejected', 'conflict', 'applied', 'merged', 'all'] as const;

export default async function Operations(props: PageProps) {
  const pid = await pidOf(props);
  const status = await param(props, 'status', STATUSES, 'problems');
  const deviceParam = (await props.searchParams)['device'];
  const device = typeof deviceParam === 'string' && deviceParam ? deviceParam : undefined;
  const res = await load(() => admin.operations(pid, status, device));
  if (!res.ok) return <ApiErrorPanel error={res.error} />;
  const ops = res.data;
  const base = `/projects/${encodeURIComponent(pid)}/operations`;
  return (
    <>
      <PageTitle title="Operations">
        <FilterLinks
          base={base}
          param="status"
          current={status}
          options={[
            ['problems', 'Failed & conflicts'],
            ['rejected', 'Rejected'],
            ['conflict', 'Conflicts'],
            ['applied', 'Applied'],
            ['merged', 'Merged'],
            ['all', 'All'],
          ]}
        />
      </PageTitle>
      <p className="mb-4 max-w-3xl text-sm text-neutral-500">
        Every change a device pushed, newest first (latest 100). A <strong>rejected</strong> operation was
        refused permanently — the device shows it as a failed change its user can fix and retry, or discard.
        {device && (
          <>
            {' '}
            Showing device <Mono>{device}</Mono> only.
          </>
        )}
      </p>
      <Table
        head={[
          'Received',
          'Status',
          'Kind',
          'Entity',
          'Record',
          'Scope',
          'Device / user',
          'Error',
          'Payload',
        ]}
        empty={ops.length === 0}
      >
        {ops.map((o) => (
          <tr key={o.op_id} data-testid="operation-row">
            <td className={td}>
              <Time iso={o.received_at} />
            </td>
            <td className={td}>
              <Badge value={o.status} />
            </td>
            <td className={td}>{o.kind}</td>
            <td className={td}>{o.entity}</td>
            <td className={td}>
              <Mono title={o.record_id}>{short(o.record_id)}</Mono>
              {o.resulting_version !== null && (
                <div className="text-xs text-neutral-500">→ v{o.resulting_version}</div>
              )}
            </td>
            <td className={td}>
              <Mono>{o.scope_id}</Mono>
            </td>
            <td className={td}>
              <Mono title={o.device_id}>{short(o.device_id)}</Mono>
              <div className="text-xs text-neutral-500">{o.principal}</div>
            </td>
            <td className={td}>
              {o.error && (
                <>
                  <Mono>{o.error.code}</Mono>
                  <div className="text-xs">{o.error.message}</div>
                </>
              )}
            </td>
            <td className={td}>
              <JsonView value={o.payload} />
            </td>
          </tr>
        ))}
      </Table>
    </>
  );
}
