import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/noto-sans-devanagari/400.css';
import '@fontsource/noto-sans-devanagari/500.css';
import { services } from '../server/container';
import './globals.css';

const DESCRIPTION =
  'Gate and parking access for office buildings: guards check plates in seconds, companies approve visitors, and it keeps working offline.';

/** Built per request, so the address in the link preview follows APP_URL at run time, not at build time. */
export function generateMetadata(): Metadata {
  const image = {
    url: '/og.png',
    width: 1200,
    height: 630,
    alt: 'The GateBay overview for a building manager',
  };
  return {
    metadataBase: new URL(process.env.APP_URL || 'http://localhost:3000'),
    title: { default: 'GateBay', template: '%s · GateBay' },
    description: DESCRIPTION,
    manifest: '/manifest.webmanifest',
    openGraph: {
      type: 'website',
      siteName: 'GateBay',
      title: 'GateBay',
      description: DESCRIPTION,
      images: [image],
    },
    twitter: {
      card: 'summary_large_image',
      title: 'GateBay',
      description: DESCRIPTION,
      images: [image],
    },
  };
}

// Sets the sidebar state before the first paint so the page does not jump.
const RAIL_SCRIPT = `try{if(localStorage.getItem('gb-rail')==='1')document.documentElement.dataset.rail='c'}catch(e){}`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const demo = services().demo.enabled;
  return (
    <html lang="en" data-demo={demo ? '' : undefined} suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: RAIL_SCRIPT }} />
      </head>
      <body>
        {demo ? (
          <div className="demo">Demo with synthetic data. Do not enter real personal data.</div>
        ) : null}
        {children}
      </body>
    </html>
  );
}
