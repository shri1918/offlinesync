import type { NextConfig } from 'next';

const config: NextConfig = {
  // pg is a Node-only dependency of server code.
  serverExternalPackages: ['pg'],
};

export default config;
