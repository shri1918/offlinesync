import { describe, expect, it, vi } from 'vitest';
import type { PushRequest } from '@offline-sync/protocol';
import { TransportError, httpTransport } from '@offline-sync/core';

const ctx = () => ({ deviceId: 'dev-1', signal: new AbortController().signal });
const okPull = (scope = 's') =>
  new Response(JSON.stringify({ scope, changes: [], cursor: 'c1', hasMore: false, serverTime: '' }), {
    status: 200,
  });

describe('httpTransport', () => {
  it('requires https except for localhost', () => {
    expect(() => httpTransport({ url: 'http://api.example.com/sync', project: 'p' })).toThrow(/https/);
    expect(() => httpTransport({ url: 'http://localhost:8000/sync', project: 'p' })).not.toThrow();
    expect(() => httpTransport({ url: 'https://api.example.com/sync', project: 'p' })).not.toThrow();
  });

  it('sends protocol, project, device and bearer headers; builds the pull URL', async () => {
    const fetch = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(okPull()));
    const t = httpTransport({
      url: 'https://api.example.com/sync/',
      project: 'proj',
      fetch,
      getAuthToken: () => 'tok',
    });
    await t.pull({ scope: 's', cursor: 'abc', limit: 50 }, ctx());
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://api.example.com/sync/pull?scope=s&limit=50&cursor=abc');
    const h = init.headers as Record<string, string>;
    expect(h['OfflineSync-Protocol']).toBe('1');
    expect(h['OfflineSync-Project']).toBe('proj');
    expect(h['OfflineSync-Device']).toBe('dev-1');
    expect(h['Authorization']).toBe('Bearer tok');
  });

  it('omits the cursor on first pull and Authorization when there is no token', async () => {
    const fetch = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(okPull()));
    const t = httpTransport({ url: 'https://x.test/sync', project: 'p', fetch, getAuthToken: () => null });
    await t.pull({ scope: 's', cursor: null, limit: 10 }, ctx());
    expect(fetch.mock.calls[0]![0]).not.toContain('cursor=');
    expect((fetch.mock.calls[0]![1].headers as Record<string, string>)['Authorization']).toBeUndefined();
  });

  it('refreshes auth once on 401 and retries with the new token', async () => {
    let token = 'old';
    const fetch = vi.fn((_url: string, init: RequestInit) =>
      Promise.resolve(
        (init.headers as Record<string, string>)['Authorization'] === 'Bearer new'
          ? okPull()
          : new Response(
              JSON.stringify({ error: { code: 'TOKEN_EXPIRED', message: 'x', retryable: false } }),
              { status: 401 },
            ),
      ),
    );
    const refreshAuth = vi.fn(() => {
      token = 'new';
    });
    const t = httpTransport({
      url: 'https://x.test/sync',
      project: 'p',
      fetch,
      getAuthToken: () => token,
      refreshAuth,
    });
    await t.pull({ scope: 's', cursor: null, limit: 10 }, ctx());
    expect(refreshAuth).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('gives up after one refresh and reports 401', async () => {
    const fetch = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'no', retryable: false } }),
          { status: 401 },
        ),
      ),
    );
    const t = httpTransport({
      url: 'https://x.test/sync',
      project: 'p',
      fetch,
      refreshAuth: () => undefined,
    });
    const err = await t.pull({ scope: 's', cursor: null, limit: 10 }, ctx()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransportError);
    expect((err as TransportError).status).toBe(401);
    expect((err as TransportError).code).toBe('UNAUTHENTICATED');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('parses Retry-After in seconds', async () => {
    const fetch = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'slow down', retryable: true } }),
          {
            status: 429,
            headers: { 'Retry-After': '30' },
          },
        ),
      );
    const t = httpTransport({ url: 'https://x.test/sync', project: 'p', fetch });
    const err = (await t.status(ctx()).catch((e: unknown) => e)) as TransportError;
    expect(err.retryAfterMs).toBe(30_000);
    expect(err.info?.retryable).toBe(true);
  });

  it('classifies network failures, invalid JSON and invalid shapes', async () => {
    const t1 = httpTransport({
      url: 'https://x.test/sync',
      project: 'p',
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });
    expect(((await t1.status(ctx()).catch((e: unknown) => e)) as TransportError).kind).toBe('network');
    const t2 = httpTransport({
      url: 'https://x.test/sync',
      project: 'p',
      fetch: () => Promise.resolve(new Response('<html>', { status: 200 })),
    });
    expect(((await t2.status(ctx()).catch((e: unknown) => e)) as TransportError).kind).toBe('protocol');
    const t3 = httpTransport({
      url: 'https://x.test/sync',
      project: 'p',
      fetch: () => Promise.resolve(okPull('other')),
    });
    expect(
      (
        (await t3
          .pull({ scope: 's', cursor: null, limit: 1 }, ctx())
          .catch((e: unknown) => e)) as TransportError
      ).kind,
    ).toBe('protocol');
  });

  it('reports a failing getAuthToken as a retryable network failure without sending the request', async () => {
    const fetch = vi.fn(() => Promise.resolve(okPull()));
    const t = httpTransport({
      url: 'https://x.test/sync',
      project: 'p',
      fetch,
      getAuthToken: () => Promise.reject(new TypeError('token endpoint unreachable')),
    });
    const error = (await t.status(ctx()).catch((e: unknown) => e)) as TransportError;
    expect(error).toBeInstanceOf(TransportError);
    expect(error.kind).toBe('network');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('times out hung requests', async () => {
    const fetch = (_u: string, init: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    const t = httpTransport({ url: 'https://x.test/sync', project: 'p', fetch, timeoutMs: 20 });
    expect(((await t.status(ctx()).catch((e: unknown) => e)) as TransportError).kind).toBe('timeout');
  });

  it('rejects push responses that do not match the request', async () => {
    const fetch = () =>
      Promise.resolve(new Response(JSON.stringify({ results: [], serverTime: '' }), { status: 200 }));
    const t = httpTransport({ url: 'https://x.test/sync', project: 'p', fetch });
    const req: PushRequest = {
      clientSchemaVersion: 1,
      operations: [{ opId: 'o', scope: 's', entity: 'e', recordId: 'r', kind: 'delete', baseVersion: 1 }],
    };
    expect(((await t.push(req, ctx()).catch((e: unknown) => e)) as TransportError).kind).toBe('protocol');
  });
});
