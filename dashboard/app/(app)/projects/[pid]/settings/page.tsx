import { ActionButton } from '@/components/action-button';
import { ApiErrorPanel, Mono, PageTitle, load } from '@/components/ui';
import { admin } from '@/lib/admin';
import { pidOf, type PageProps } from '@/lib/params';
import { runGc } from '../../../actions';

export const dynamic = 'force-dynamic';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 border-b border-neutral-200 py-2 sm:grid-cols-3 dark:border-neutral-800">
      <dt className="text-sm text-neutral-500">{label}</dt>
      <dd className="text-sm sm:col-span-2">{children}</dd>
    </div>
  );
}

export default async function Settings(props: PageProps) {
  const pid = await pidOf(props);
  const res = await load(() => admin.config(pid));
  if (!res.ok) return <ApiErrorPanel error={res.error} />;
  const c = res.data;
  const { type: authType, ...authOptions } = c.auth;
  const { type: authzType, ...authzOptions } = c.authorization;
  return (
    <>
      <PageTitle title="Configuration" />
      <p className="mb-4 max-w-3xl text-sm text-neutral-500">
        Read-only view of the project in the server’s <Mono>offlinesync.toml</Mono> (change it there and
        restart the server). Secrets are never sent to the dashboard.
      </p>
      <dl className="max-w-3xl" data-testid="config">
        <Row label="Project">
          {c.name} (<Mono>{c.id}</Mono>)
        </Row>
        <Row label="Authentication">
          <Mono>{authType}</Mono>
          {Object.entries(authOptions).map(([k, v]) => (
            <div key={k} className="text-xs text-neutral-500">
              {k}: <Mono>{JSON.stringify(v)}</Mono>
            </div>
          ))}
        </Row>
        <Row label="Authorization">
          <Mono>{authzType}</Mono>
          {Object.entries(authzOptions).map(([k, v]) => (
            <div key={k} className="text-xs text-neutral-500">
              {k}: <Mono>{JSON.stringify(v)}</Mono>
            </div>
          ))}
        </Row>
        <Row label="Allowed browser origins (CORS)">
          {c.corsOrigins.length
            ? c.corsOrigins.map((o) => (
                <div key={o}>
                  <Mono>{o}</Mono>
                </div>
              ))
            : 'none'}
        </Row>
        <Row label="Client schema versions">
          {c.minClientSchemaVersion}–{c.currentSchemaVersion}
        </Row>
        <Row label="Record values in the dashboard">
          {c.adminShowRecordValues ? 'shown' : 'hidden (admin_show_record_values = false)'}
        </Row>
        <Row label="Limits">
          {Object.entries(c.limits).map(([k, v]) => (
            <div key={k} className="num">
              {k}: {v}
            </div>
          ))}
        </Row>
      </dl>
      <section className="mt-8 max-w-3xl">
        <h2 className="mb-2 font-medium">Maintenance</h2>
        <p className="mb-3 text-sm text-neutral-500">
          Removes tombstones and request log entries older than the server’s retention settings. Devices that
          last synced before the removed tombstones will do a full resync of the affected scopes.
        </p>
        <ActionButton
          action={runGc}
          fields={{ project: pid }}
          label="Run cleanup now"
          confirm="Confirm cleanup"
        />
      </section>
    </>
  );
}
