import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/noto-sans-devanagari/400.css';
import '@fontsource/noto-sans-devanagari/500.css';
import './globals.css';

export const metadata = { title: 'GateBay', manifest: '/manifest.webmanifest' };

// Sets the sidebar state before the first paint so the page does not jump.
const RAIL_SCRIPT = `try{if(localStorage.getItem('gb-rail')==='1')document.documentElement.dataset.rail='c'}catch(e){}`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: RAIL_SCRIPT }} />
      </head>
      <body>
        <div className="demo">Demo with synthetic data. Do not enter real personal data.</div>
        {children}
      </body>
    </html>
  );
}
