import type { NextConfig } from 'next';

const PERMISSIONS = 'camera=(), microphone=(), geolocation=(), payment=()';

const securityHeaders = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'Permissions-Policy', value: PERMISSIONS },
  // Strict-Transport-Security is set per request in proxy.ts, because it depends on APP_URL at run time.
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
      // The gate screen scans the QR code of a visitor pass. The last rule that sets a header wins.
      {
        source: '/gate',
        headers: [{ key: 'Permissions-Policy', value: PERMISSIONS.replace('()', '(self)') }],
      },
    ];
  },
  poweredByHeader: false,
  reactStrictMode: true,
  // Native or driver packages stay outside the bundle.
  serverExternalPackages: ['@node-rs/argon2', 'pg', '@prisma/adapter-pg', '@prisma/client'],
  transpilePackages: ['@gatebay/shared', '@gatebay/db', '@gatebay/decision', '@gatebay/seed'],
};

export default config;
