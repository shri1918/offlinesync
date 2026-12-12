import type { PullRequest, PushRequest } from '@offline-sync/protocol';
import {
  HEADERS,
  PROTOCOL_VERSION,
  parseErrorEnvelope,
  validatePullResponse,
  validatePushResponse,
  validateStatusResponse,
} from '@offline-sync/protocol';
import { SDK_VERSION } from '../version.js';
import type { Transport, TransportContext } from './types.js';
import { TransportError } from './types.js';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface HttpTransportOptions {
  /** Base URL of the sync endpoints, e.g. "https://api.example.com/sync". HTTPS is required in production. */
  url: string;
  /** Project id configured on the server. */
  project: string;
  /** Returns the current access token from the app's own auth. Called before every request. */
  getAuthToken?: () => string | null | undefined | Promise<string | null | undefined>;
  /** Called once when the server answers 401; the request is then retried once. */
  refreshAuth?: () => void | Promise<void>;
  headers?: Record<string, string>;
  fetch?: FetchLike;
  /** Per-request timeout. Default 30 s. */
  timeoutMs?: number;
  /** Allow http:// URLs other than localhost (never do this in production). */
  allowInsecure?: boolean;
}

function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

function isLocalhost(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

/** Implements the OfflineSync protocol v1 over HTTP(S) with fetch. */
export function httpTransport(options: HttpTransportOptions): Transport {
  const base = new URL(options.url.replace(/\/+$/, ''));
  if (
    base.protocol !== 'https:' &&
    !(base.protocol === 'http:' && (isLocalhost(base) || options.allowInsecure))
  ) {
    throw new Error(`OfflineSync server URL must use https (got ${base.protocol})`);
  }
  const doFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 30_000;
  const baseUrl = base.toString().replace(/\/+$/, '');

  async function request(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    ctx: TransportContext,
  ): Promise<unknown> {
    let refreshed = false;
    for (;;) {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        [HEADERS.protocol]: String(PROTOCOL_VERSION),
        [HEADERS.project]: options.project,
        [HEADERS.device]: ctx.deviceId,
        [HEADERS.client]: `offlinesync-js/${SDK_VERSION}`,
        ...options.headers,
      };
      let token: string | null | undefined;
      try {
        token = await options.getAuthToken?.();
      } catch (cause) {
        // Typically the app's token endpoint is unreachable (offline): retried like a network failure.
        throw new TransportError('network', 'getAuthToken failed', { cause });
      }
      if (token) headers['Authorization'] = `Bearer ${token}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';

      const controller = new AbortController();
      const onAbort = (): void => controller.abort();
      if (ctx.signal.aborted) throw new TransportError('aborted', 'Request aborted');
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      let response: Response;
      let text: string;
      try {
        response = await doFetch(`${baseUrl}${path}`, {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: controller.signal,
        });
        text = await response.text();
      } catch (cause) {
        if (timedOut)
          throw new TransportError('timeout', `Request timed out after ${timeoutMs} ms`, { cause });
        if (ctx.signal.aborted) throw new TransportError('aborted', 'Request aborted', { cause });
        throw new TransportError('network', 'Network request failed', { cause });
      } finally {
        clearTimeout(timer);
        ctx.signal.removeEventListener('abort', onAbort);
      }

      let json: unknown = undefined;
      if (text.length > 0) {
        try {
          json = JSON.parse(text);
        } catch (cause) {
          if (response.ok) throw new TransportError('protocol', 'Response is not valid JSON', { cause });
        }
      }

      if (response.status === 401 && options.refreshAuth && !refreshed) {
        refreshed = true;
        await options.refreshAuth();
        continue;
      }
      if (!response.ok) {
        const info = parseErrorEnvelope(json);
        const retryAfterMs = parseRetryAfter(response.headers.get('Retry-After'), Date.now());
        throw new TransportError('http', info?.message ?? `HTTP ${response.status}`, {
          status: response.status,
          ...(info ? { info } : {}),
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        });
      }
      return json;
    }
  }

  return {
    async push(req: PushRequest, ctx) {
      const json = await request('POST', '/push', req, ctx);
      const v = validatePushResponse(
        json,
        req.operations.map((o) => o.opId),
      );
      if (!v.ok) throw new TransportError('protocol', `Invalid push response: ${v.error}`);
      return v.value;
    },
    async pull(req: PullRequest, ctx) {
      const params = new URLSearchParams({ scope: req.scope, limit: String(req.limit) });
      if (req.cursor !== null) params.set('cursor', req.cursor);
      const json = await request('GET', `/pull?${params.toString()}`, undefined, ctx);
      const v = validatePullResponse(json, req.scope);
      if (!v.ok) throw new TransportError('protocol', `Invalid pull response: ${v.error}`);
      return v.value;
    },
    async status(ctx) {
      const json = await request('GET', '/status', undefined, ctx);
      const v = validateStatusResponse(json);
      if (!v.ok) throw new TransportError('protocol', `Invalid status response: ${v.error}`);
      return v.value;
    },
  };
}
