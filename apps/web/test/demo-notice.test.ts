import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

/** The "synthetic data" notice belongs to a demo. In a real building it would be wrong. */
const web = vi.hoisted(() => ({ demo: false }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('../src/server/container', () => ({
  services: () => ({ demo: { enabled: web.demo } }),
}));

async function page(demo: boolean): Promise<{ marked: boolean; html: string }> {
  web.demo = demo;
  const { default: RootLayout } = await import('../src/app/layout');
  const html = (await RootLayout({ children: 'x' })) as ReactElement<Record<string, unknown>>;
  return { marked: html.props['data-demo'] !== undefined, html: JSON.stringify(html) };
}

describe('the demo notice', () => {
  it('is on every page in demo mode, and on none without it', async () => {
    const on = await page(true);
    expect(on.marked).toBe(true); // the page height leaves room for the notice
    expect(on.html).toContain('Do not enter real personal data');
    const off = await page(false);
    expect(off.marked).toBe(false);
    expect(off.html).not.toContain('synthetic');
  });
});
