import type { FetchLike } from '@offline-sync/core';

export type Fault =
  /** The request never reaches the server. */
  | { type: 'offline' }
  /** The server processes the request, but the response is lost. The key idempotency case. */
  | { type: 'dropResponse' }
  /** Nothing comes back until the client aborts (timeout). */
  | { type: 'hang' }
  /** The request is delivered twice; the client sees the second response. */
  | { type: 'duplicate' }
  /** An HTTP error is returned without reaching the server. */
  | { type: 'status'; status: number; code?: string; retryAfterSeconds?: number }
  /** A 200 response with a body that is not valid JSON. */
  | { type: 'corrupt' }
  /** The response is delayed. */
  | { type: 'delay'; ms: number };

export interface FaultRequest {
  method: string;
  path: string;
  /** 1-based count of requests seen by this wrapper. */
  n: number;
}

export interface FaultyFetch extends FetchLike {
  readonly log: { request: FaultRequest; fault: Fault | null }[];
}

const networkError = (): TypeError => new TypeError('fetch failed (simulated)');

/** Wraps a fetch function and injects the fault chosen by `decide` for each request. */
export function faultyFetch(inner: FetchLike, decide: (req: FaultRequest) => Fault | null): FaultyFetch {
  let n = 0;
  const log: FaultyFetch['log'] = [];
  const fn = async (input: string, init: RequestInit): Promise<Response> => {
    const req = { method: (init.method ?? 'GET').toUpperCase(), path: new URL(input).pathname, n: ++n };
    const fault = decide(req);
    log.push({ request: req, fault });
    if (!fault) return inner(input, init);
    switch (fault.type) {
      case 'offline':
        throw networkError();
      case 'dropResponse':
        await inner(input, init);
        throw networkError();
      case 'hang':
        return new Promise<Response>((_, reject) => {
          const abort = (): void => reject(new DOMException('Aborted', 'AbortError'));
          if (init.signal?.aborted) abort();
          else init.signal?.addEventListener('abort', abort, { once: true });
        });
      case 'duplicate':
        await inner(input, init);
        return inner(input, init);
      case 'status':
        return new Response(
          JSON.stringify({
            error: {
              code: fault.code ?? `HTTP_${fault.status}`,
              message: 'Injected fault',
              retryable: fault.status >= 500 || fault.status === 429,
            },
          }),
          {
            status: fault.status,
            headers: {
              'Content-Type': 'application/json',
              ...(fault.retryAfterSeconds !== undefined
                ? { 'Retry-After': String(fault.retryAfterSeconds) }
                : {}),
            },
          },
        );
      case 'corrupt':
        await inner(input, init);
        return new Response('<html>proxy error</html>', { status: 200 });
      case 'delay':
        await new Promise((r) => setTimeout(r, fault.ms));
        return inner(input, init);
    }
  };
  return Object.assign(fn, { log });
}
