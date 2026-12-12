/**
 * Black-box conformance suite for OfflineSync protocol v1 (docs/architecture/05-sync-protocol.md).
 *
 * Point it at any server: it only uses HTTP. The target must provide three users:
 *   - writer:   read+write on `scope`
 *   - reader:   read-only on `scope`
 *   - outsider: no access to `scope`
 * and an entity whose conflict policy is `manual` (the default).
 *
 * Every run uses fresh ids, so it can be repeated against the same server.
 */
import type { PullResponse, PushResponse, PushResult } from '@offline-sync/protocol';
import { validatePullResponse, validatePushResponse, validateStatusResponse } from '@offline-sync/protocol';

export interface ConformanceTarget {
  name: string;
  /** Base URL of the sync endpoints, e.g. http://127.0.0.1:8787/sync */
  baseUrl: string;
  project: string;
  scope: string;
  entity: string;
  tokens: { writer: string; reader: string; outsider: string };
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
}

export interface TestApi {
  describe(name: string, fn: () => void): void;
  it(name: string, fn: () => Promise<void>, timeout?: number): void;
}

class ConformanceFailure extends Error {}
function check(cond: unknown, message: string): asserts cond {
  if (!cond) throw new ConformanceFailure(message);
}
/** JSON with sorted object keys: key order carries no meaning in JSON (and jsonb reorders keys). */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(',')}}`;
}
/**
 * Record data: every expected field has the expected value. The server's record may carry more fields
 * (defaults, server-authoritative or table columns the device did not set), which is allowed.
 */
function hasFields(actual: unknown, expected: Record<string, unknown>, message: string): void {
  check(actual !== null && typeof actual === 'object', `${message}: no record data`);
  const a = actual as Record<string, unknown>;
  for (const [k, v] of Object.entries(expected)) {
    same(a[k], v, `${message}: field ${k}`);
  }
}
function same(actual: unknown, expected: unknown, message: string): void {
  const a = canonical(actual);
  const e = canonical(expected);
  if (a !== e) throw new ConformanceFailure(`${message}\n  expected: ${e}\n  actual:   ${a}`);
}

let counter = 0;
const uid = (p: string): string =>
  `${p}-${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function protocolConformance(target: ConformanceTarget, t: TestApi): void {
  const doFetch = target.fetch ?? ((i: string, init: RequestInit) => globalThis.fetch(i, init));

  const headers = (token: string | null, device: string, extra: Record<string, string> = {}) => ({
    'OfflineSync-Protocol': '1',
    'OfflineSync-Project': target.project,
    'OfflineSync-Device': device,
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  });

  async function call(
    method: 'GET' | 'POST',
    path: string,
    token: string | null,
    device: string,
    body?: unknown,
    extra?: Record<string, string>,
  ): Promise<{ status: number; json: unknown; headers: Headers }> {
    const res = await doFetch(`${target.baseUrl}${path}`, {
      method,
      headers: headers(token, device, extra),
      ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json, headers: res.headers };
  }

  const errorCode = (json: unknown): string | undefined =>
    (json as { error?: { code?: string } } | null)?.error?.code;

  class Client {
    readonly device = uid('dev');
    constructor(readonly token: string) {}
    async push(ops: Record<string, unknown>[]): Promise<PushResult[]> {
      const r = await call('POST', '/push', this.token, this.device, {
        clientSchemaVersion: 1,
        operations: ops,
      });
      check(r.status === 200, `push expected 200, got ${r.status}: ${JSON.stringify(r.json)}`);
      const v = validatePushResponse(
        r.json,
        ops.map((o) => o['opId'] as string),
      );
      check(v.ok, `push response is invalid: ${v.ok ? '' : v.error}`);
      return v.value.results;
    }
    async pull(cursor: string | null, limit = 100): Promise<PullResponse> {
      const q = new URLSearchParams({ scope: target.scope, limit: String(limit) });
      if (cursor) q.set('cursor', cursor);
      const r = await call('GET', `/pull?${q.toString()}`, this.token, this.device);
      check(r.status === 200, `pull expected 200, got ${r.status}: ${JSON.stringify(r.json)}`);
      const v = validatePullResponse(r.json, target.scope);
      check(v.ok, `pull response is invalid: ${v.ok ? '' : v.error}`);
      return v.value;
    }
    async pullAll(
      cursor: string | null,
      limit = 100,
    ): Promise<{ changes: PullResponse['changes']; cursor: string }> {
      const changes: PullResponse['changes'] = [];
      let c = cursor;
      for (let i = 0; i < 1000; i++) {
        const page = await this.pull(c, limit);
        changes.push(...page.changes);
        c = page.cursor;
        if (!page.hasMore) return { changes, cursor: c };
      }
      throw new ConformanceFailure('pagination did not terminate');
    }
  }

  const op = (kind: 'create' | 'update' | 'delete', recordId: string, extra: Record<string, unknown>) => ({
    opId: uid('op'),
    scope: target.scope,
    entity: target.entity,
    recordId,
    kind,
    ...extra,
  });
  const create = (id: string, data: Record<string, unknown>) => op('create', id, { baseVersion: null, data });
  const update = (id: string, base: number, changes: Record<string, unknown>) =>
    op('update', id, { baseVersion: base, changes });
  const del = (id: string, base: number) => op('delete', id, { baseVersion: base });

  /** Current cursor of the scope, so later assertions only look at changes made by this test. */
  async function freshCursor(c: Client): Promise<string> {
    return (await c.pullAll(null, 1000)).cursor;
  }

  t.describe(`OfflineSync protocol v1 conformance: ${target.name}`, () => {
    t.it('GET /status describes the server', async () => {
      const r = await call('GET', '/status', target.tokens.writer, uid('dev'));
      check(r.status === 200, `status ${r.status}`);
      const v = validateStatusResponse(r.json);
      check(v.ok, 'status response shape');
      const s = v.value;
      check(s.protocolVersions.includes(1), 'supports protocol 1');
      same(s.project, target.project, 'project echoed');
      check(s.limits.maxPushOperations >= 1 && s.limits.maxPullLimit >= 1, 'limits are advertised');
    });

    t.it('create, update and delete are applied with server versions and seqs', async () => {
      const w = new Client(target.tokens.writer);
      const id = uid('rec');
      const [c] = await w.push([create(id, { title: 'a', n: 1 })]);
      check(c?.status === 'applied', `create applied (${JSON.stringify(c)})`);
      same(c.version, 1, 'version starts at 1');
      same([c.record.version, c.record.deleted], [1, false], 'record returned');
      hasFields(c.record.data, { title: 'a', n: 1 }, 'record returned');
      const [u] = await w.push([update(id, 1, { n: 2 })]);
      check(u?.status === 'applied' && u.version === 2, 'update applied as version 2');
      hasFields(u.record.data, { title: 'a', n: 2 }, 'update merges into the record');
      check(BigInt(u.seq) > BigInt(c.seq), 'seq increases');
      const [d] = await w.push([del(id, 2)]);
      check(
        d?.status === 'applied' && d.version === 3 && d.record.deleted && d.record.data === null,
        'delete',
      );
    });

    t.it('repeated opIds are idempotent; reused opIds with other content are rejected', async () => {
      const w = new Client(target.tokens.writer);
      const id = uid('rec');
      const first = create(id, { title: 'x' });
      const [a] = await w.push([first]);
      const [b] = await w.push([first]);
      check(b !== undefined && 'duplicate' in b && b.duplicate === true, 'repeat is marked duplicate');
      same({ ...b, duplicate: undefined }, { ...a, duplicate: undefined }, 'repeat returns the same result');
      const [reuse] = await w.push([{ ...create(uid('rec'), { title: 'y' }), opId: first.opId }]);
      check(
        reuse?.status === 'rejected' && reuse.error.code === 'IDEMPOTENCY_KEY_REUSED',
        'key reuse rejected',
      );
      const [again] = await w.push([update(id, 1, { title: 'z' })]);
      check(again?.status === 'applied' && again.version === 2, 'only one effect from the repeated create');
    });

    t.it('pull pages through changes in seq order with an opaque cursor, latest state once', async () => {
      const w = new Client(target.tokens.writer);
      const start = await freshCursor(w);
      const ids = Array.from({ length: 5 }, () => uid('rec'));
      await w.push(ids.map((id, i) => create(id, { title: `t${i}` })));
      await w.push([update(ids[1]!, 1, { title: 'changed' })]);
      const { changes, cursor } = await w.pullAll(start, 2);
      const mine = changes.filter((c) => ids.includes(c.recordId));
      same(mine.map((c) => c.recordId).sort(), [...ids].sort(), 'each record exactly once');
      hasFields(mine.find((c) => c.recordId === ids[1])?.data, { title: 'changed' }, 'latest state');
      const seqs = changes.map((c) => BigInt(c.seq));
      check(
        seqs.every((s, i) => i === 0 || s > seqs[i - 1]!),
        'strictly increasing seqs',
      );
      const { changes: none } = await w.pullAll(cursor);
      check(
        none.every((c) => !ids.includes(c.recordId)),
        'nothing new after the final cursor',
      );
    });

    t.it('tombstones are delivered to incremental pulls', async () => {
      const w = new Client(target.tokens.writer);
      const id = uid('rec');
      await w.push([create(id, { title: 'x' })]);
      const cursor = await freshCursor(w);
      await w.push([del(id, 1)]);
      const { changes } = await w.pullAll(cursor);
      const t = changes.find((c) => c.recordId === id);
      check(t?.deleted === true && t.data === null && t.version === 2, 'tombstone in feed');
    });

    t.it('field-level merge: different fields from two devices both apply', async () => {
      const a = new Client(target.tokens.writer);
      const b = new Client(target.tokens.writer);
      const id = uid('rec');
      await a.push([create(id, { title: 'A', status: 'open' })]);
      await a.push([update(id, 1, { title: 'A2' })]);
      const [r] = await b.push([update(id, 1, { status: 'done' })]);
      check(r?.status === 'applied', `non-overlapping edit applies (${JSON.stringify(r)})`);
      hasFields(r.record.data, { title: 'A2', status: 'done' }, 'both changes kept');
    });

    t.it('same field from two devices is a conflict; later ops of the record are deferred', async () => {
      const a = new Client(target.tokens.writer);
      const b = new Client(target.tokens.writer);
      const id = uid('rec');
      await a.push([create(id, { title: 'A' })]);
      await a.push([update(id, 1, { title: 'from A' })]);
      const [c, d] = await b.push([update(id, 1, { title: 'from B' }), update(id, 1, { other: 1 })]);
      check(c?.status === 'conflict', `conflict reported (${JSON.stringify(c)})`);
      same(c.conflict.kind, 'update_update', 'kind');
      same(c.conflict.fields, ['title'], 'fields');
      same([c.conflict.server.version, c.conflict.server.deleted], [2, false], 'server state');
      hasFields(c.conflict.server.data, { title: 'from A' }, 'server state');
      check(
        d?.status === 'deferred' && d.error.code === 'BLOCKED_BY_PRIOR_OPERATION' && d.error.retryable,
        'later op deferred',
      );
    });

    t.it("a device's own earlier writes never conflict with its later ones", async () => {
      const a = new Client(target.tokens.writer);
      const id = uid('rec');
      await a.push([create(id, { title: '0' })]);
      const rs = await a.push([update(id, 1, { title: '1' }), update(id, 1, { title: '2' })]);
      check(
        rs.every((r) => r.status === 'applied'),
        `own writes apply (${JSON.stringify(rs)})`,
      );
    });

    t.it('delete vs update is a conflict; an update based on the tombstone resurrects', async () => {
      const a = new Client(target.tokens.writer);
      const b = new Client(target.tokens.writer);
      const id = uid('rec');
      await a.push([create(id, { title: 'A', status: 'open' })]);
      await a.push([del(id, 1)]);
      const [c] = await b.push([update(id, 1, { status: 'done' })]);
      check(c?.status === 'conflict' && c.conflict.kind === 'delete_update', 'delete_update conflict');
      const [r] = await b.push([update(id, 2, { title: 'A', status: 'done' })]);
      check(r?.status === 'applied' && !r.record.deleted, 'resurrected');
      hasFields(r.record.data, { title: 'A', status: 'done' }, 'resurrected data');
    });

    t.it('permanent errors are rejected per operation', async () => {
      const w = new Client(target.tokens.writer);
      const id = uid('rec');
      await w.push([create(id, { title: 'a' })]);
      const [exists, missing] = await w.push([
        create(id, { title: 'b' }),
        update(uid('rec'), 1, { title: 'x' }),
      ]);
      check(exists?.status === 'rejected' && exists.error.code === 'ALREADY_EXISTS', 'ALREADY_EXISTS');
      check(missing?.status === 'rejected' && missing.error.code === 'RECORD_NOT_FOUND', 'RECORD_NOT_FOUND');
      check(!exists.error.retryable, 'not retryable');
    });

    t.it('request-level errors use the error envelope and the documented statuses', async () => {
      const dev = uid('dev');
      const tok = target.tokens.writer;
      const bad = await call('POST', '/push', tok, dev, 'not json');
      same([bad.status, errorCode(bad.json)], [400, 'MALFORMED_REQUEST'], 'malformed body');
      const cursor = await call(
        'GET',
        `/pull?scope=${encodeURIComponent(target.scope)}&cursor=%25bogus`,
        tok,
        dev,
      );
      same([cursor.status, errorCode(cursor.json)], [400, 'INVALID_CURSOR'], 'invalid cursor');
      const proto = await call('GET', '/status', tok, dev, undefined, { 'OfflineSync-Protocol': '99' });
      same([proto.status, errorCode(proto.json)], [426, 'PROTOCOL_UPGRADE_REQUIRED'], 'protocol version');
      const project = await call('GET', '/status', tok, dev, undefined, {
        'OfflineSync-Project': uid('nope'),
      });
      same([project.status, errorCode(project.json)], [404, 'UNKNOWN_PROJECT'], 'unknown project');
      const anon = await call('GET', '/status', null, dev);
      check(anon.status === 401, `missing credentials → 401 (got ${anon.status})`);
      const att = await call('POST', '/attachments', tok, dev, {});
      same(att.status, 501, 'attachments not implemented in v1');
    });

    t.it('authorization is enforced per scope on the server', async () => {
      const w = new Client(target.tokens.writer);
      const reader = new Client(target.tokens.reader);
      const outsider = new Client(target.tokens.outsider);
      const id = uid('rec');
      await w.push([create(id, { title: 'secret' })]);
      const { changes } = await reader.pullAll(null, 1000);
      check(
        changes.some((c) => c.recordId === id),
        'reader can read',
      );
      const r = await call('POST', '/push', reader.token, reader.device, {
        clientSchemaVersion: 1,
        operations: [update(id, 1, { title: 'hacked' })],
      });
      const blocked =
        r.status === 403 || (r.status === 200 && (r.json as PushResponse).results[0]?.status === 'rejected');
      check(blocked, `reader cannot write (${r.status} ${JSON.stringify(r.json)})`);
      const o = await call(
        'GET',
        `/pull?scope=${encodeURIComponent(target.scope)}`,
        outsider.token,
        outsider.device,
      );
      same([o.status, errorCode(o.json)], [403, 'FORBIDDEN'], 'outsider cannot read');
      check(!JSON.stringify(o.json).includes('secret'), 'no data in the error');
      const [after] = await w.push([update(id, 1, { other: true })]);
      check(after?.status === 'applied' && after.version === 2, 'record unchanged by the reader');
    });

    t.it('a device id is bound to the user who first used it', async () => {
      const w = new Client(target.tokens.writer);
      await w.pull(null, 1);
      const r = await call(
        'GET',
        `/pull?scope=${encodeURIComponent(target.scope)}`,
        target.tokens.reader,
        w.device,
      );
      same([r.status, errorCode(r.json)], [403, 'DEVICE_OWNED_BY_OTHER_PRINCIPAL'], 'device hijack refused');
    });
  });
}
