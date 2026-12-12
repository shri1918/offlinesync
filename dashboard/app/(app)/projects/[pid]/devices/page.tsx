import Link from 'next/link';
import { ActionButton } from '@/components/action-button';
import { Time } from '@/components/time';
import { ApiErrorPanel, Badge, JsonView, Mono, PageTitle, Table, load, td } from '@/components/ui';
import { admin } from '@/lib/admin';
import { pidOf, type PageProps } from '@/lib/params';
import { deviceAction } from '../../../actions';

export const dynamic = 'force-dynamic';

export default async function Devices(props: PageProps) {
  const pid = await pidOf(props);
  const res = await load(() => admin.devices(pid));
  if (!res.ok) return <ApiErrorPanel error={res.error} />;
  const devices = res.data;
  const base = `/projects/${encodeURIComponent(pid)}`;
  return (
    <>
      <PageTitle title="Devices" />
      <p className="mb-4 max-w-3xl text-sm text-neutral-500">
        A device is one app installation’s local database. <strong>Revoke</strong> refuses all its further
        requests (its unsynced changes stay on it); <strong>Request resync</strong> makes it download each
        scope again on its next pull.
      </p>
      <Table
        head={[
          'Device',
          'User',
          'Status',
          'Last seen',
          'Last push',
          'Last pull',
          'Client',
          'Telemetry',
          'Actions',
        ]}
        empty={devices.length === 0}
      >
        {devices.map((d) => (
          <tr key={d.device_id} data-testid="device-row">
            <td className={td}>
              <Mono>{d.device_id}</Mono>
              <div className="mt-1">
                <Link
                  className="text-xs underline"
                  href={`${base}/operations?status=all&device=${encodeURIComponent(d.device_id)}`}
                >
                  operations
                </Link>
              </div>
            </td>
            <td className={td}>{d.principal}</td>
            <td className={td}>
              <Badge value={d.status} />
              {d.resync_requested_at && <div className="mt-1 text-xs text-neutral-500">resync requested</div>}
            </td>
            <td className={td}>
              <Time iso={d.last_seen_at} />
            </td>
            <td className={td}>
              <Time iso={d.last_push_at} />
            </td>
            <td className={td}>
              <Time iso={d.last_pull_at} />
            </td>
            <td className={`${td} text-xs`}>
              {d.client ?? '—'}
              {d.schema_version !== null && (
                <div className="text-neutral-500">schema v{d.schema_version}</div>
              )}
            </td>
            <td className={td}>
              <JsonView value={d.telemetry} />
            </td>
            <td className={`${td} space-y-1`}>
              {d.status === 'active' ? (
                <ActionButton
                  action={deviceAction}
                  fields={{ project: pid, device: d.device_id, action: 'revoke' }}
                  label="Revoke"
                  confirm="Confirm revoke"
                  tone="danger"
                />
              ) : (
                <ActionButton
                  action={deviceAction}
                  fields={{ project: pid, device: d.device_id, action: 'reactivate' }}
                  label="Reactivate"
                  confirm="Confirm reactivate"
                />
              )}
              <div>
                <ActionButton
                  action={deviceAction}
                  fields={{ project: pid, device: d.device_id, action: 'resync' }}
                  label="Request resync"
                  confirm="Confirm resync"
                />
              </div>
            </td>
          </tr>
        ))}
      </Table>
    </>
  );
}
