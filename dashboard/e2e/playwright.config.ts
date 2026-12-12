/**
 * Dashboard end to end against a real OfflineSync server: `pnpm test:e2e:dashboard` from the repository
 * root (scripts/with-python-server.sh provides the server, its database and the admin token).
 */
import { defineConfig, devices } from '@playwright/test';

const server = process.env['OFFLINESYNC_SERVER_URL'];
const adminToken = process.env['OFFLINESYNC_ADMIN_TOKEN'];
if (!server || !adminToken)
  throw new Error('Run through scripts/with-python-server.sh (needs the server and admin token)');
const channel = process.env['PW_CHANNEL'];
const browsers = (process.env['BROWSERS'] ?? 'chromium').split(',');
const deviceFor: Record<string, string> = {
  chromium: 'Desktop Chrome',
  firefox: 'Desktop Firefox',
  webkit: 'Desktop Safari',
};

export const PASSWORD = 'e2e-dashboard-password-123';

export default defineConfig({
  testDir: '.',
  outputDir: '../test-results',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: 'http://127.0.0.1:3100', trace: 'retain-on-failure' },
  projects: browsers.map((name) => ({
    name,
    use: {
      ...devices[deviceFor[name] ?? 'Desktop Chrome'],
      ...(name === 'chromium' && channel ? { channel } : {}),
      ...(process.env['PW_NO_SANDBOX'] ? { launchOptions: { args: ['--no-sandbox'] } } : {}),
    },
  })),
  webServer: {
    cwd: '..', // the dashboard app (relative to this config file)
    command: 'pnpm exec next build && pnpm exec next start --hostname 127.0.0.1 --port 3100',
    url: 'http://127.0.0.1:3100/login',
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      OFFLINESYNC_SERVER_URL: server,
      OFFLINESYNC_ADMIN_TOKEN: adminToken,
      DASHBOARD_SESSION_SECRET: 'e2e-dashboard-session-secret-0123456789abcdef',
      DASHBOARD_PASSWORD: PASSWORD,
      DASHBOARD_INSECURE_COOKIES: '1',
      NEXT_TELEMETRY_DISABLED: '1',
    },
  },
});
