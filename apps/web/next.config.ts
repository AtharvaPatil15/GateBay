import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  // Native or driver packages stay outside the bundle.
  serverExternalPackages: ['@node-rs/argon2', 'pg', '@prisma/adapter-pg', '@prisma/client'],
  transpilePackages: ['@gatebay/shared', '@gatebay/db', '@gatebay/decision'],
};

export default config;
