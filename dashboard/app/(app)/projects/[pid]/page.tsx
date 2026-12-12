import Link from 'next/link';
import { StackedBars, type Row } from '@/components/bar-chart';
import { Time } from '@/components/time';
import { ApiErrorPanel, Badge, Mono, PageTitle, Stat, Table, load, short, td } from '@/components/ui';
import { admin } from '@/lib/admin';
import { pidOf, type PageProps } from '@/lib/params';

export const dynamic = 'force-dynamic';

export default async function Overview(props: PageProps) {
  const pid = await pidOf(props);
  const res = await load(() =>
    Promise.all([
      admin.overview(pid),
      admin.stats(pid, 24),
      admin.operations(pid, 'problems'),
      admin.projects(),
    ]),
  );
  if (!res.ok) return <ApiErrorPanel error={res.error} />;
  const [ov, hours, problems, projects] = res.data;
  const name = projects.find((p) => p.id === pid)?.name ?? pid;
  const base = `/projects/${encodeURIComponent(pid)}`;
  const opRows: Row[] = hours.map((h) => ({
    at: h.hour,
    values: { rejected: h.ops_rejected, applied: h.ops_applied, conflict: h.ops_conflict },
  }));
  const reqRows: Row[] = hours.map((h) => ({
    at: h.hour,
    values: { failed: h.requests_failed, ok: h.requests_ok },
  }));
  return (
    <>
      <PageTitle title={name} />
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Summary">
        <Stat label="Devices" value={ov.devices} href={`${base}/devices`} />
        <Stat label="Active in 24 h" value={ov.activeDevices24h} href={`${base}/devices`} />
        <Stat label="Records" value={ov.records} href={`${base}/entities`} />
        <Stat label="Scopes" value={ov.scopes} />
        <Stat label="Operations in 24 h" value={ov.operations24h} href={`${base}/operations?status=all`} />
        <Stat label="Open conflicts" value={ov.openConflicts} href={`${base}/conflicts`} tone="warning" />
        <Stat
          label="Rejected in 24 h"
          value={ov.rejected24h}
          href={`${base}/operations?status=rejected`}
          tone="critical"
        />
        <Stat
          label="Failed requests in 24 h"
          value={ov.requestErrors24h}
          href={`${base}/activity`}
          tone="critical"
        />
      </section>
      <section className="mt-6 grid gap-4 xl:grid-cols-2" aria-label="Last 24 hours">
        <StackedBars
          title="Operations per hour"
          rows={opRows}
          series={[
            { key: 'rejected', label: 'Rejected', color: 'var(--series-rejected)', icon: '✕' },
            { key: 'applied', label: 'Applied', color: 'var(--series-applied)' },
            { key: 'conflict', label: 'Conflict', color: 'var(--series-conflict)', icon: '⚠' },
          ]}
        />
        <StackedBars
          title="Sync requests per hour"
          rows={reqRows}
          series={[
            { key: 'failed', label: 'Failed', color: 'var(--series-rejected)', icon: '✕' },
            { key: 'ok', label: 'OK', color: 'var(--series-applied)' },
          ]}
        />
      </section>
      <section className="mt-8">
        <div className="mb-2 flex items-baseline justify-between">
          <h2 className="font-medium">Recent problems</h2>
          <Link href={`${base}/operations`} className="text-sm underline">
            All problem operations
          </Link>
        </div>
        <Table
          head={['Received', 'Status', 'Entity', 'Record', 'Device', 'Error']}
          empty={problems.length === 0}
        >
          {problems.slice(0, 8).map((o) => (
            <tr key={o.op_id}>
              <td className={td}>
                <Time iso={o.received_at} />
              </td>
              <td className={td}>
                <Badge value={o.status} />
              </td>
              <td className={td}>{o.entity}</td>
              <td className={td}>
                <Mono title={o.record_id}>{short(o.record_id)}</Mono>
              </td>
              <td className={td}>
                <Mono title={o.device_id}>{short(o.device_id)}</Mono>
              </td>
              <td className={td}>
                {o.error
                  ? `${o.error.code ?? ''} ${o.error.message ?? ''}`
                  : o.status === 'conflict'
                    ? 'Conflict'
                    : ''}
              </td>
            </tr>
          ))}
        </Table>
      </section>
    </>
  );
}
