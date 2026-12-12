// Response shapes of the server's admin API (/admin/v1), as served by server/python/src/offlinesync_server/admin.py.
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export interface Project {
  id: string;
  name: string;
  entities: string[];
}

export interface Overview {
  devices: number;
  activeDevices24h: number;
  records: number;
  tombstones: number;
  scopes: number;
  operations24h: number;
  rejected24h: number;
  openConflicts: number;
  requestErrors24h: number;
}

export interface HourStats {
  hour: string;
  requests_ok: number;
  requests_failed: number;
  ops_applied: number;
  ops_conflict: number;
  ops_rejected: number;
}

export interface Device {
  device_id: string;
  principal: string;
  client: string | null;
  schema_version: number | null;
  status: 'active' | 'revoked';
  resync_requested_at: string | null;
  telemetry: Json;
  first_seen_at: string;
  last_seen_at: string;
  last_push_at: string | null;
  last_pull_at: string | null;
}

export interface Operation {
  op_id: string;
  device_id: string;
  principal: string;
  scope_id: string;
  entity: string;
  record_id: string;
  kind: string;
  base_version: number | null;
  status: 'applied' | 'merged' | 'conflict' | 'rejected';
  error: { code?: string; message?: string } | null;
  payload: Json;
  resulting_version: number | null;
  seq: string | number | null;
  received_at: string;
}

export interface Conflict {
  id: string;
  scope_id: string;
  entity: string;
  record_id: string;
  op_id: string;
  device_id: string;
  kind: string;
  fields: string[] | null;
  base_version: number | null;
  server_version: number | null;
  incoming: Json;
  server_values: Json;
  policy: string;
  status: 'open' | 'resolved' | 'auto_resolved';
  resolved_by: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface RequestLog {
  id: number | string;
  device_id: string | null;
  principal: string | null;
  kind: string;
  scope_id: string | null;
  op_count: number | null;
  change_count: number | null;
  outcome: string;
  duration_ms: number | null;
  request_id: string | null;
  at: string;
}

export interface AuditEntry {
  id: number | string;
  actor_type: string;
  actor: string;
  action: string;
  target: string | null;
  details: Json;
  at: string;
}

export interface EntityInfo {
  name: string;
  conflict: string;
  onDeleteUpdate: string;
  readOnlyFields: string[];
  fieldGroups: string[][];
  hasSchema: boolean;
  records: number;
  storage:
    | { type: 'records' }
    | {
        type: 'table';
        table: string;
        idColumn: string;
        scopeColumn: string | null;
        scopePrefix: string;
        fields: Record<string, string>;
      };
}

export interface ProjectConfig {
  id: string;
  name: string;
  auth: { type: string } & Record<string, Json>;
  authorization: { type: string } & Record<string, Json>;
  corsOrigins: string[];
  minClientSchemaVersion: number;
  currentSchemaVersion: number;
  adminShowRecordValues: boolean;
  limits: Record<string, number>;
}

export interface Health {
  database: string;
  migration: string | null;
  projects: number;
}
