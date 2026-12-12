import { ActionButton } from '@/components/action-button';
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
import { dismissConflict } from '../../../actions';

export const dynamic = 'force-dynamic';

export default async function Conflicts(props: PageProps) {
  const pid = await pidOf(props);
  const status = await param(props, 'status', ['open', 'resolved', 'auto_resolved', 'all'], 'open');
  const res = await load(() => admin.conflicts(pid, status));
  if (!res.ok) return <ApiErrorPanel error={res.error} />;
  const rows = res.data;
  return (
    <>
      <PageTitle title="Conflicts">
        <FilterLinks
          base={`/projects/${encodeURIComponent(pid)}/conflicts`}
          param="status"
          current={status}
          options={[
            ['open', 'Open'],
            ['auto_resolved', 'Auto-resolved'],
            ['resolved', 'Resolved'],
            ['all', 'All'],
          ]}
        />
      </PageTitle>
      <p className="mb-4 max-w-3xl text-sm text-neutral-500">
        Concurrent edits of the same fields. The user resolves an open conflict in the app;{' '}
        <strong>Dismiss</strong> only closes it here — the device keeps its copy until the app resolves it.
        Auto-resolved conflicts were settled by the entity’s policy (last write wins, server wins).
      </p>
      <Table
        head={['Detected', 'Status', 'Kind', 'Entity / record', 'Fields', 'Incoming', 'Server', 'Policy', '']}
        empty={rows.length === 0}
      >
        {rows.map((c) => (
          <tr key={c.id} data-testid="conflict-row">
            <td className={td}>
              <Time iso={c.created_at} />
            </td>
            <td className={td}>
              <Badge value={c.status} />
              {c.resolved_by && <div className="mt-1 text-xs text-neutral-500">by {c.resolved_by}</div>}
            </td>
            <td className={td}>{c.kind.replace('_', ' / ')}</td>
            <td className={td}>
              {c.entity}
              <div>
                <Mono title={c.record_id}>{short(c.record_id)}</Mono>
              </div>
              <div className="text-xs text-neutral-500">
                v{c.base_version ?? '?'} → server v{c.server_version ?? '?'}
              </div>
            </td>
            <td className={td}>{c.fields?.join(', ') ?? '—'}</td>
            <td className={td}>
              <JsonView value={c.incoming} />
            </td>
            <td className={td}>
              <JsonView value={c.server_values} />
            </td>
            <td className={td}>{c.policy}</td>
            <td className={td}>
              {c.status === 'open' && (
                <ActionButton
                  action={dismissConflict}
                  fields={{ project: pid, conflict: c.id }}
                  label="Dismiss"
                  confirm="Confirm dismiss"
                />
              )}
              <div className="mt-1 text-xs text-neutral-500">
                device <Mono title={c.device_id}>{short(c.device_id)}</Mono>
              </div>
            </td>
          </tr>
        ))}
      </Table>
    </>
  );
}
