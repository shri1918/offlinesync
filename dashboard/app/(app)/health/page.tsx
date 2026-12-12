import { ApiErrorPanel, Badge, Mono, PageTitle, load } from '@/components/ui';
import { admin, serverProbe } from '@/lib/admin';
import { loadConfig } from '@/lib/config';

export const dynamic = 'force-dynamic';

export default async function Health() {
  const probe = await serverProbe();
  const res = await load(() => admin.health());
  const { serverUrl } = loadConfig();
  return (
    <>
      <PageTitle title="Server health" />
      <dl className="max-w-xl space-y-3 text-sm" data-testid="health">
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">Server</dt>
          <dd>
            <Mono>{serverUrl}</Mono>
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">Process (/healthz)</dt>
          <dd>
            <Badge value={probe.live ? 'ok' : 'down'} />
            {probe.latencyMs !== null && (
              <span className="num ml-2 text-neutral-500">{probe.latencyMs} ms</span>
            )}
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">Database (/readyz)</dt>
          <dd>
            <Badge value={probe.ready ? 'ok' : 'unavailable'} />
          </dd>
        </div>
        {res.ok ? (
          <>
            <div className="flex justify-between gap-4">
              <dt className="text-neutral-500">Database migration</dt>
              <dd>
                <Mono>{res.data.migration ?? 'none'}</Mono>
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-neutral-500">Projects</dt>
              <dd className="num">{res.data.projects}</dd>
            </div>
          </>
        ) : (
          <ApiErrorPanel error={res.error} />
        )}
      </dl>
    </>
  );
}
