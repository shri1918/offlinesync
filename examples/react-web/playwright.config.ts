/**
 * Browser end-to-end tests of the example against a real OfflineSync server:
 *
 *   scripts/with-python-server.sh pnpm --filter @offline-sync/example-react-web test:e2e
 *
 * OFFLINESYNC_SERVER_URL (set by with-python-server.sh) is baked into the production build that
 * `vite preview` serves, so the service worker is exercised too. BROWSERS=chromium,firefox,webkit picks
 * engines (default chromium); PW_CHANNEL=chrome uses an installed Google Chrome.
 */
import { defineConfig, devices } from '@playwright/test';

const server = process.env['OFFLINESYNC_SERVER_URL'];
if (!server) throw new Error('Set OFFLINESYNC_SERVER_URL (run through scripts/with-python-server.sh)');
const channel = process.env['PW_CHANNEL'];
const browsers = (process.env['BROWSERS'] ?? 'chromium').split(',');
const deviceFor: Record<string, string> = {
  chromium: 'Desktop Chrome',
  firefox: 'Desktop Firefox',
  webkit: 'Desktop Safari',
};

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: 'http://127.0.0.1:4173', trace: 'retain-on-failure' },
  projects: browsers.map((name) => ({
    name,
    use: {
      ...devices[deviceFor[name] ?? 'Desktop Chrome'],
      ...(name === 'chromium' && channel ? { channel } : {}),
      ...(process.env['PW_NO_SANDBOX'] ? { launchOptions: { args: ['--no-sandbox'] } } : {}),
    },
  })),
  webServer: {
    command: 'pnpm exec vite build && pnpm exec vite preview --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 120_000,
    env: { VITE_OFFLINESYNC_URL: server, VITE_OFFLINESYNC_PROJECT: 'dev' },
  },
});
