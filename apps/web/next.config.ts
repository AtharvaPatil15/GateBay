import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@gatebay/shared', '@gatebay/db', '@gatebay/decision'],
};

export default config;
