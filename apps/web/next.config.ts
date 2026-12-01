import path from 'node:path';
import type { NextConfig } from 'next';

const repoRoot = path.join(import.meta.dirname, '../..');

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Only the Docker build sets this, to get a self-contained server bundle. The bundle contains
  // symlinks, which Windows can block for users without administrator rights.
  ...(process.env.NEXT_STANDALONE === '1' ? { output: 'standalone' as const } : {}),
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
};

export default nextConfig;
