/**
 * Runs the protocol conformance suite against
 *   1. the in-process test server (always), and
 *   2. a real server when OFFLINESYNC_SERVER_URL is set (e.g. the Python reference server; see
 *      scripts/test-python-server.sh). Tokens default to the dev config's users.
 */
import { MemoryServer } from '@offline-sync/testing';
import { describe, it } from 'vitest';
import { protocolConformance } from '../src/index.js';

const memory = new MemoryServer({
  project: 'conf',
  authenticate: (token) => token,
  scopeAccess: (principal) =>
    principal === 'writer' ? 'readwrite' : principal === 'reader' ? 'read' : 'none',
});

protocolConformance(
  {
    name: 'MemoryServer (@offline-sync/testing)',
    baseUrl: 'https://memory.test/sync',
    project: 'conf',
    scope: 'conf:a',
    entity: 'tasks',
    tokens: { writer: 'writer', reader: 'reader', outsider: 'outsider' },
    fetch: memory.fetch,
  },
  { describe, it },
);

const url = process.env['OFFLINESYNC_SERVER_URL'];
// One run per project, e.g. "dev,mapped" (generic store and existing-table store).
const projects = (
  process.env['OFFLINESYNC_SERVER_PROJECTS'] ??
  process.env['OFFLINESYNC_SERVER_PROJECT'] ??
  'dev'
)
  .split(',')
  .map((p) => p.trim())
  .filter(Boolean);
if (url) {
  for (const project of projects) {
    protocolConformance(
      {
        name: `${url} (project ${project})`,
        baseUrl: url.replace(/\/+$/, ''),
        project,
        scope: process.env['OFFLINESYNC_CONFORMANCE_SCOPE'] ?? 'conf:a',
        entity: process.env['OFFLINESYNC_CONFORMANCE_ENTITY'] ?? 'tasks',
        tokens: {
          writer: process.env['OFFLINESYNC_TOKEN_WRITER'] ?? 'alice',
          reader: process.env['OFFLINESYNC_TOKEN_READER'] ?? 'rita',
          outsider: process.env['OFFLINESYNC_TOKEN_OUTSIDER'] ?? 'otto',
        },
      },
      { describe, it },
    );
  }
}
