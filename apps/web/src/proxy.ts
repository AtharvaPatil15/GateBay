import { NextResponse, type NextRequest } from 'next/server';

/**
 * Content Security Policy with a fresh nonce for every request (doc 05 section 3, ADR-010). Pages are all rendered
 * per request, so the nonce costs nothing extra. Scripts run only with the nonce (and what they load, through
 * 'strict-dynamic'). Inline style attributes are allowed because React components set a few; inline style
 * elements and scripts are not.
 */
export function proxy(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const dev = process.env.NODE_ENV === 'development';
  // Only when the site is served over https; on plain http it would break every sub-resource (local production runs).
  const https = (process.env.APP_URL ?? '').startsWith('https:');
  const csp = [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    // Development only: Next's error overlay injects its own style tags without a nonce. A nonce makes the browser
    // ignore 'unsafe-inline', so the dev policy leaves the nonce out. Production keeps the nonce.
    dev ? `style-src 'self' 'unsafe-inline'` : `style-src 'self' 'nonce-${nonce}'`,
    `style-src-attr 'unsafe-inline'`,
    `img-src 'self' blob: data:`,
    `font-src 'self'`,
    `connect-src 'self'`,
    `worker-src 'self'`,
    `manifest-src 'self'`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
    ...(https ? ['upgrade-insecure-requests'] : []),
  ].join('; ');

  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', csp);
  // Read when the request arrives, not when the image is built, so a container built without APP_URL still sends it.
  if (process.env.NODE_ENV === 'production' && (process.env.APP_URL ?? '').startsWith('https:'))
    response.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  return response;
}

export const config = {
  matcher: [{ source: '/((?!_next/static|_next/image|favicon.ico|icon.svg|demo-plates/).*)' }],
};
