// Application termination: a real process is SIGKILLed at random moments while it writes to a SQLite file
// and syncs over HTTP; it is restarted on the same file each time. Checks, after all rounds:
//   - every create and update the process reported as committed reached the server (nothing lost);
//   - the restarted device converges: nothing pending or failed, its records equal the server's;
//   - no duplicate logical effects and no writes from a stale view: each update sets v to the value the
//     device showed plus one, so every record's server version must equal 1 + v.
// Needs `pnpm build` (the child imports the packages' built output). CRASH_ROUNDS sets the rounds.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { MemoryServer } from '@offline-sync/testing';

const CHILD = fileURLToPath(new URL('./crash-child.mjs', import.meta.url));
const ROUNDS = Number(process.env['CRASH_ROUNDS'] ?? 12);
// The child process runs the built packages; without `pnpm build` the test is skipped (pnpm check builds).
const BUILT =
  existsSync(fileURLToPath(new URL('../../core/dist/index.js', import.meta.url))) &&
  existsSync(fileURLToPath(new URL('../dist/node.js', import.meta.url)));
const memory = new MemoryServer();
let http: Server;
let url = '';

beforeAll(async () => {
  http = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
      void memory
        .fetch(`http://x${req.url ?? '/'}`, {
          method: req.method ?? 'GET',
          headers,
          ...(chunks.length ? { body: Buffer.concat(chunks).toString() } : {}),
        })
        .then(async (r) => {
          res.writeHead(r.status, Object.fromEntries(r.headers.entries()));
          res.end(await r.text());
        });
    });
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/sync`;
});
afterAll(() => new Promise<void>((r) => http.close(() => r())));

function run(env: Record<string, string>, killAfterMs: number | null): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', CHILD], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (err += d.toString()));
    const timer = killAfterMs === null ? null : setTimeout(() => child.kill('SIGKILL'), killAfterMs);
    child.on('exit', (code, signal) => {
      if (timer) clearTimeout(timer);
      if (signal === 'SIGKILL' || code === 0) resolve(out);
      else reject(new Error(`child exited with ${code}: ${err}`));
    });
  });
}

it.skipIf(!BUILT)(
  `loses no committed write across ${ROUNDS} kill -9 restarts and converges`,
  { timeout: 600_000 },
  async () => {
    const db = join(mkdtempSync(join(tmpdir(), 'offlinesync-crash-')), 'device.db');
    const created = new Set<string>();
    const updatedTo = new Map<string, number>(); // highest v reported committed per record
    for (let round = 0; round < ROUNDS; round++) {
      const out = await run({ DB: db, URL: url, SEED: String(round + 1) }, 150 + ((round * 97) % 400));
      for (const line of out.split('\n')) {
        const [t, id, v] = line.split(' ');
        if (t === 'C' && id) created.add(id);
        if (t === 'U' && id && v) updatedTo.set(id, Math.max(updatedTo.get(id) ?? 0, Number(v)));
      }
    }
    const final = JSON.parse((await run({ DB: db, URL: url, FINAL: '1' }, null)).trim()) as {
      pending: number;
      failed: number;
      conflicts: number;
      items: { id: string; v: number }[];
    };
    expect(created.size).toBeGreaterThan(ROUNDS); // the rounds really wrote something
    expect(final).toMatchObject({ pending: 0, failed: 0, conflicts: 0 });

    const server = new Map(
      memory
        .records('ws:1')
        .filter((r) => !r.deleted)
        .map((r) => [r.id, r]),
    );
    for (const id of created)
      expect(server.has(id), `committed create ${id} missing on the server`).toBe(true);
    for (const [id, v] of updatedTo) {
      expect(
        (server.get(id)?.data as { v: number }).v,
        `committed update of ${id} lost`,
      ).toBeGreaterThanOrEqual(v);
    }
    // Converged: the device's records are exactly the server's.
    expect(final.items.map((d) => [d.id, d.v]).sort()).toEqual(
      [...server.values()].map((r) => [r.id, (r.data as { v: number }).v]).sort(),
    );
    // No duplicate effects: every update raises v by one, so version = 1 + v.
    // Each update raises v by one from the value the device showed, so version = 1 + v. An extra version
    // means an update was applied twice or was written from a stale view of the user's own change.
    for (const r of server.values())
      expect(r.version, `record ${r.id} has extra applied operations`).toBe(1 + (r.data as { v: number }).v);
  },
);
