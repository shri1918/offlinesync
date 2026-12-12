import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const pkg = (p: string): string => fileURLToPath(new URL(`../../packages/${p}`, import.meta.url));

/**
 * Writes the list of built files to precache-manifest.json; the service worker (public/sw.js) caches them
 * at install time, so the app opens offline even on the first reload after the first visit.
 */
function precacheManifest(): Plugin {
  return {
    name: 'precache-manifest',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
      this.emitFile({
        type: 'asset',
        fileName: 'precache-manifest.json',
        source: JSON.stringify({ files: ['./', ...files.map((f) => `./${f}`)] }),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), precacheManifest()],
  base: './',
  // In this repository the example uses the packages' sources directly. An application installs the
  // published packages from npm instead and needs none of these aliases.
  resolve: {
    alias: {
      '@offline-sync/core': pkg('core/src/index.ts'),
      '@offline-sync/protocol': pkg('protocol/src/index.ts'),
      '@offline-sync/web': pkg('web/src/index.ts'),
      '@offline-sync/react': pkg('react/src/index.tsx'),
    },
  },
  server: { port: 5173, strictPort: true },
  build: { sourcemap: true },
});
