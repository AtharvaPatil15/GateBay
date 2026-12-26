import type { MetadataRoute } from 'next';

/** Only the public front pages may be indexed. Everything else is private, and /r/ and /p/ carry a secret in the address. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: ['/$', '/demo', '/login', '/og.png', '/favicon.ico', '/icon.svg', '/_next/static/'],
      disallow: ['/', '/r/', '/p/'],
    },
  };
}
