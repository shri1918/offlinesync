import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (pkg: string): string =>
  fileURLToPath(new URL(`./packages/${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@offlinesync/protocol': src('protocol'),
      '@offlinesync/core': src('core'),
      '@offlinesync/testing': src('testing'),
      '@offlinesync/conformance': fileURLToPath(
        new URL('./tests/protocol-conformance/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'tests/*/test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
  },
});
