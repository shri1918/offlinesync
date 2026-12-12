/**
 * Browser tests: the IndexedDB adapter conformance suite and browser platform tests in real browsers.
 * BROWSERS=chromium,firefox,webkit selects engines (default chromium). PW_CHANNEL=chrome uses an
 * installed Google Chrome instead of Playwright's bundled Chromium.
 */
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';

const browsers = (process.env['BROWSERS'] ?? 'chromium').split(',') as ('chromium' | 'firefox' | 'webkit')[];
const channel = process.env['PW_CHANNEL'];

export default defineConfig({
  ...(base.resolve ? { resolve: base.resolve } : {}),
  test: {
    // BENCH=1 runs the browser benchmarks instead of the tests.
    include: process.env['BENCH']
      ? ['packages/web/bench/**/*.test.ts']
      : ['packages/web/test/browser/**/*.test.ts'],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({
        launchOptions: {
          ...(channel ? { channel } : {}),
          ...(process.env['PW_NO_SANDBOX'] ? { args: ['--no-sandbox'] } : {}),
        },
      }),
      instances: browsers.map((browser) => ({ browser })),
    },
  },
});
