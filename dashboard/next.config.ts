import type { NextConfig } from 'next';

const config: NextConfig = {
  // Self-contained server build for the Docker image (docker/dashboard.Dockerfile).
  output: 'standalone',
  poweredByHeader: false,
  headers() {
    return Promise.resolve([
      {
        // Everything but content-hashed static assets: pages show live operational data.
        source: '/((?!_next/static).*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'Cache-Control', value: 'no-store' },
        ],
      },
    ]);
  },
};

export default config;
