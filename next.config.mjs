import { fileURLToPath } from 'node:url';

const sourceRoot = fileURLToPath(new URL('./src/', import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Baseline for every response. HTML documents additionally get a nonce script policy in src/middleware.ts.
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), browsing-topics=()' },
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
      { key: 'Cross-Origin-Resource-Policy', value: 'same-site' },
      { key: 'X-Permitted-Cross-Domain-Policies', value: 'none' },
      { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
    ] }];
  },
  // Shared hosting exposes host CPUs but imposes a much smaller thread quota.
  experimental: {
    cpus: 1,
    workerThreads: false,
    staticGenerationMaxConcurrency: 1,
  },
  serverExternalPackages: ['unpdf', 'pg'],
  // Native PostgreSQL is shared by IAM and all database-backed server routes.
  // Explicitly retain the locked driver and its runtime dependencies in traced deployments.
  outputFileTracingIncludes: {
    '/*': ['pg','pg-connection-string','pg-pool','pg-protocol','pg-types','pg-int8',
      'postgres-array','postgres-bytea','postgres-date','postgres-interval','xtend','pgpass','split2']
      .map(name => `./node_modules/${name}/**/*`),
  },
  webpack: (config, { isServer }) => {
    // Explicit absolute alias matches tsconfig; preserve Next's built-in aliases.
    config.resolve.alias = { ...config.resolve.alias, '@': sourceRoot };
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        path: false,
      };
    }
    return config;
  },
};

export default nextConfig;
