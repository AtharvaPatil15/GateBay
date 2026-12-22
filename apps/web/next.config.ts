import type { NextConfig } from 'next';

const securityHeaders = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  // Only meaningful over https, so it is sent in production builds only.
  ...(process.env.NODE_ENV === 'production' && (process.env.APP_URL ?? '').startsWith('https:')
    ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' }]
    : []),
];

const config: NextConfig = {
  async headers() {
    // Link pages carry a secret in the address: never cached, never passed on in a Referer header.
    const linkHeaders = [
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'Cache-Control', value: 'no-store' },
    ];
    return [
      { source: '/:path*', headers: securityHeaders },
      { source: '/r/:path*', headers: linkHeaders },
      { source: '/p/:path*', headers: linkHeaders },
    ];
  },
  reactStrictMode: true,
  // Native or driver packages stay outside the bundle.
  serverExternalPackages: ['@node-rs/argon2', 'pg', '@prisma/adapter-pg', '@prisma/client'],
  transpilePackages: ['@gatebay/shared', '@gatebay/db', '@gatebay/decision', '@gatebay/seed'],
};

export default config;
