import { ApiErrorPanel, Mono, PageTitle, Table, load, td } from '@/components/ui';
import { admin } from '@/lib/admin';
import { pidOf, type PageProps } from '@/lib/params';

export const dynamic = 'force-dynamic';

const POLICY: Record<string, string> = {
  manual: 'Manual — the user decides',
  lastWriteWins: 'Last write wins',
  serverWins: 'Server wins',
};

export default async function Entities(props: PageProps) {
  const pid = await pidOf(props);
  const res = await load(() => admin.entities(pid));
  if (!res.ok) return <ApiErrorPanel error={res.error} />;
  const { entities, minClientSchemaVersion, currentSchemaVersion } = res.data;
  return (
    <>
      <PageTitle title="Entities" />
      <p className="mb-4 text-sm text-neutral-500">
        Client schema versions accepted: {minClientSchemaVersion}–{currentSchemaVersion}. Entities are
        configured in the server’s <Mono>offlinesync.toml</Mono>.
      </p>
      <Table
        head={[
          'Entity',
          'Records',
          'Stored in',
          'Conflicts',
          'Delete vs update',
          'Read-only fields',
          'Field groups',
          'JSON Schema',
        ]}
        empty={entities.length === 0}
      >
        {entities.map((e) => (
          <tr key={e.name} data-testid="entity-row">
            <td className={`${td} font-medium`}>{e.name}</td>
            <td className={`${td} num text-right`}>{e.records.toLocaleString()}</td>
            <td className={td}>
              {e.storage.type === 'table' ? (
                <>
                  <Mono>{e.storage.table}</Mono>
                  <div className="mt-1 text-xs text-neutral-500">
                    id <Mono>{e.storage.idColumn}</Mono>, scope{' '}
                    <Mono>
                      {e.storage.scopePrefix}
                      {e.storage.scopeColumn ? `{${e.storage.scopeColumn}}` : '{os_scope}'}
                    </Mono>
                  </div>
                  <div className="mt-1 text-xs text-neutral-500">
                    {Object.entries(e.storage.fields)
                      .map(([f, c]) => (f === c ? f : `${f} → ${c}`))
                      .join(', ')}
                  </div>
                </>
              ) : (
                'OfflineSync record store'
              )}
            </td>
            <td className={td}>{POLICY[e.conflict] ?? e.conflict}</td>
            <td className={td}>{e.onDeleteUpdate}</td>
            <td className={td}>{e.readOnlyFields.join(', ') || '—'}</td>
            <td className={td}>{e.fieldGroups.map((g) => g.join(' + ')).join('; ') || '—'}</td>
            <td className={td}>{e.hasSchema ? 'yes' : 'no'}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}
