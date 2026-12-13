import { defineConfig, devices } from '@playwright/test';

const channel = process.env['PW_CHANNEL'];
const browsers = (process.env['BROWSERS'] ?? 'chromium').split(',');
const deviceFor: Record<string, string> = {
  chromium: 'Desktop Chrome',
  firefox: 'Desktop Firefox',
  webkit: 'Desktop Safari',
};

export default defineConfig({
  testDir: '.',
  outputDir: '../test-results',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: 'http://127.0.0.1:3200', trace: 'retain-on-failure' },
  projects: browsers.map((name) => ({
    name,
    use: {
      ...devices[deviceFor[name] ?? 'Desktop Chrome'],
      ...(name === 'chromium' && channel ? { channel } : {}),
      ...(process.env['PW_NO_SANDBOX'] ? { launchOptions: { args: ['--no-sandbox'] } } : {}),
    },
  })),
  webServer: {
    cwd: '..',
    command: 'pnpm exec next build && python3 -m http.server 3200 --bind 127.0.0.1 --directory out',
    url: 'http://127.0.0.1:3200/',
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
