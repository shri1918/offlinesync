// Server-side client for the OfflineSync admin API. The admin token never leaves the dashboard server
// (ADR-0012): pages and actions call this; browsers only ever see rendered HTML.
import { loadConfig } from './config';
import type {
  AuditEntry,
  Conflict,
  Device,
  EntityInfo,
  Health,
  HourStats,
  Operation,
  Overview,
  Project,
  ProjectConfig,
  RequestLog,
} from './types';

export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const cfg = loadConfig();
  let res: Response;
  try {
    res = await fetch(`${cfg.serverUrl}/admin/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${cfg.adminToken}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new AdminApiError(
      0,
      'UNREACHABLE',
      `OfflineSync server unreachable at ${cfg.serverUrl} (${String(error)})`,
    );
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new AdminApiError(res.status, 'BAD_RESPONSE', `Admin API answered ${res.status} with non-JSON`);
  }
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string } } | null)?.error;
    if (res.status === 404 && !err) {
      throw new AdminApiError(
        404,
        'ADMIN_DISABLED',
        'The admin API is not enabled on this server (OFFLINESYNC_ADMIN_TOKEN_SHA256)',
      );
    }
    throw new AdminApiError(
      res.status,
      err?.code ?? `HTTP_${res.status}`,
      err?.message ?? `Admin API answered ${res.status}`,
    );
  }
  return json as T;
}

const p = (pid: string) => `/projects/${encodeURIComponent(pid)}`;
const qs = (params: Record<string, string | number | undefined>) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
};

export const admin = {
  projects: () => call<{ projects: Project[] }>('GET', '/projects').then((r) => r.projects),
  overview: (pid: string) => call<Overview>('GET', `${p(pid)}/overview`),
  stats: (pid: string, hours = 24) =>
    call<{ hours: HourStats[] }>('GET', `${p(pid)}/stats${qs({ hours })}`).then((r) => r.hours),
  entities: (pid: string) =>
    call<{ entities: EntityInfo[]; minClientSchemaVersion: number; currentSchemaVersion: number }>(
      'GET',
      `${p(pid)}/entities`,
    ),
  config: (pid: string) => call<ProjectConfig>('GET', `${p(pid)}/config`),
  devices: (pid: string) => call<{ devices: Device[] }>('GET', `${p(pid)}/devices`).then((r) => r.devices),
  operations: (pid: string, status: string, device?: string) =>
    call<{ operations: Operation[] }>('GET', `${p(pid)}/operations${qs({ status, device })}`).then(
      (r) => r.operations,
    ),
  conflicts: (pid: string, status: string) =>
    call<{ conflicts: Conflict[] }>('GET', `${p(pid)}/conflicts${qs({ status })}`).then((r) => r.conflicts),
  activity: (pid: string) =>
    call<{ requests: RequestLog[] }>('GET', `${p(pid)}/activity`).then((r) => r.requests),
  audit: (pid: string) => call<{ entries: AuditEntry[] }>('GET', `${p(pid)}/audit`).then((r) => r.entries),
  health: () => call<Health>('GET', '/health'),
  deviceAction: (pid: string, deviceId: string, action: 'revoke' | 'reactivate' | 'resync') =>
    call<{ ok: true }>('POST', `${p(pid)}/devices/${encodeURIComponent(deviceId)}/${action}`),
  dismissConflict: (pid: string, id: string) =>
    call<{ ok: true }>('POST', `${p(pid)}/conflicts/${encodeURIComponent(id)}/dismiss`),
  gc: (pid: string, body: { tombstoneRetentionDays?: number; requestRetentionDays?: number }) =>
    call<{ tombstonesRemoved: number; scopesAffected: number; requestsRemoved: number }>(
      'POST',
      `${p(pid)}/maintenance/gc`,
      body,
    ),
};

/** Server's own liveness/readiness (public endpoints, no token). */
export async function serverProbe(): Promise<{ live: boolean; ready: boolean; latencyMs: number | null }> {
  const { serverUrl } = loadConfig();
  const started = Date.now();
  const get = (path: string) =>
    fetch(`${serverUrl}${path}`, { cache: 'no-store', signal: AbortSignal.timeout(5_000) }).then(
      (r) => r.ok,
      () => false,
    );
  const [live, ready] = await Promise.all([get('/healthz'), get('/readyz')]);
  return { live, ready, latencyMs: live ? Date.now() - started : null };
}
