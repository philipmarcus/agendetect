import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  outputFileTracingRoot: __dirname,
  serverExternalPackages: ['ioredis', 'neo4j-driver'],
  reactStrictMode: true,
  poweredByHeader: false,
  async rewrites() {
    return [
      {
        source: '/_ag/telemetry',
        destination: '/api/telemetry',
      },
      {
        source: '/_ag/trap',
        destination: '/api/trap',
      },
      {
        source: '/_ag/health',
        destination: '/api/health',
      },
      {
        source: '/_ag/agendetect.js',
        destination: '/_ag/agent-guard.js',
      },
    ];
  },
};

export default nextConfig;
