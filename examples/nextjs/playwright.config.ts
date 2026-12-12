/**
 * End-to-end test of the Next.js example against a real OfflineSync server and PostgreSQL:
 *
 *   pnpm test:e2e:nextjs        (from the repository root; see scripts/test-nextjs-example.sh)
 */
import { defineConfig, devices } from '@playwright/test';

const server = process.env['OFFLINESYNC_SERVER_URL'];
const database = process.env['OFFLINESYNC_TEST_DATABASE_URL'];
const jwtSecret = process.env['INVENTORY_SYNC_JWT_SECRET'];
if (!server || !database || !jwtSecret) {
  throw new Error(
    'Run through scripts/test-nextjs-example.sh (needs the sync server, database and JWT secret)',
  );
}
const channel = process.env['PW_CHANNEL'];
const browsers = (process.env['BROWSERS'] ?? 'chromium').split(',');
const deviceFor: Record<string, string> = {
  chromium: 'Desktop Chrome',
  firefox: 'Desktop Firefox',
  webkit: 'Desktop Safari',
};

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: 'http://127.0.0.1:3000', trace: 'retain-on-failure' },
  projects: browsers.map((name) => ({
    name,
    use: {
      ...devices[deviceFor[name] ?? 'Desktop Chrome'],
      ...(name === 'chromium' && channel ? { channel } : {}),
      ...(process.env['PW_NO_SANDBOX'] ? { launchOptions: { args: ['--no-sandbox'] } } : {}),
    },
  })),
  webServer: {
    command: 'pnpm exec next build && pnpm exec next start --hostname 127.0.0.1 --port 3000',
    url: 'http://127.0.0.1:3000/login',
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      APP_DATABASE_URL: database,
      APP_SESSION_SECRET: 'e2e-session-secret-0123456789abcdef0123456789',
      INVENTORY_SYNC_JWT_SECRET: jwtSecret,
      NEXT_PUBLIC_OFFLINESYNC_URL: server,
      NEXT_TELEMETRY_DISABLED: '1',
      // The test serves over plain http on 127.0.0.1.
      ALLOW_INSECURE_COOKIES: '1',
    },
  },
});
