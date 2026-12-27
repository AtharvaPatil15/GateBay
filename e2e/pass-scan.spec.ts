import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import QRCode from 'qrcode';

/**
 * AC-PASS-10: the guard scans the QR code of a visitor pass. Chromium's pretend camera plays a short film of the very
 * code the pass page shows, so the whole path runs: camera, decoder, the pass check and the entry.
 */
test.use({
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

/** A still picture of a QR code as a raw film (YUV4MPEG2), the format Chromium takes for its pretend camera. */
function film(file: string, text: string) {
  const [w, h, scale] = [640, 480, 8];
  const { modules } = QRCode.create(text);
  const x0 = (w - modules.size * scale) >> 1;
  const y0 = (h - modules.size * scale) >> 1;
  const light = Buffer.alloc(w * h, 235);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [col, row] = [Math.floor((x - x0) / scale), Math.floor((y - y0) / scale)];
      const inside = col >= 0 && row >= 0 && col < modules.size && row < modules.size;
      if (inside && modules.get(row, col)) light[y * w + x] = 16;
    }
  const frame = Buffer.concat([Buffer.from('FRAME\n'), light, Buffer.alloc((w * h) / 2, 128)]);
  const head = Buffer.from(`YUV4MPEG2 W${w} H${h} F10:1 Ip A1:1 C420jpeg\n`);
  writeFileSync(file, Buffer.concat([head, ...Array<Buffer>(5).fill(frame)]));
}

/** Remembers every camera stream the page opens, to see that it is switched off again. */
const watchCamera = (target: Page | BrowserContext) =>
  target.addInitScript(() => {
    const w = window as unknown as { cams: MediaStreamTrack[] };
    w.cams = [];
    const m = navigator.mediaDevices;
    const open = m.getUserMedia.bind(m);
    m.getUserMedia = async (c) => {
      const s = await open(c);
      w.cams.push(...s.getTracks());
      return s;
    };
  });
/** How many cameras are on now, and that at least one was. */
const camerasOn = (page: Page) =>
  page.evaluate(() => {
    const { cams } = window as unknown as { cams: MediaStreamTrack[] };
    return cams.length ? cams.filter((t) => t.readyState === 'live').length : null;
  });
const scanButton = (page: Page) => page.getByRole('button', { name: 'Scan the pass' });
const plate = () => `MH02QR${1000 + Math.floor(Math.random() * 8999)}`;

async function startDemo(page: Page) {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/, { timeout: 30_000 });
}

test('the guard scans a visitor pass and lets the visitor in', async ({ page, baseURL }) => {
  await startDemo(page);
  await page.getByRole('button', { name: 'Company admin' }).click();
  await page.waitForURL(/\/(vehicles|inbox|requests|log|passes)/);
  await page.goto('/passes');
  const name = page.locator('#p-name');
  if (!(await name.isVisible())) await page.locator('summary', { hasText: 'New pass' }).click();
  await name.fill('Camera Visitor');
  await page.getByRole('button', { name: 'Create pass' }).click();
  const token = /\/p\/([\w-]{43})/.exec(
    await page.locator('section[aria-label="Pass details"]').innerHTML(),
  )![1]!;

  const dir = mkdtempSync(join(tmpdir(), 'gatebay-camera-'));
  film(join(dir, 'pass.y4m'), token);
  const phone = await chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-video-capture=${join(dir, 'pass.y4m')}`,
    ],
  });
  try {
    const ctx = await phone.newContext({
      baseURL: baseURL!,
      viewport: { width: 320, height: 700 },
      storageState: await page.context().storageState(),
    });
    await watchCamera(ctx);
    const gate = await ctx.newPage();
    const problems: string[] = [];
    gate.on('console', (m) => {
      if (m.type() === 'error') problems.push(m.text());
    });
    await gate.goto('/passes');
    await gate.getByRole('button', { name: 'Guard', exact: true }).click();
    await gate.waitForURL(/\/gate/);

    // Scanned before the plate is typed: the pass waits for it. The first scan also loads the page again, because the
    // guard came here from a page that may not use the camera; what was typed is kept.
    await scanButton(gate).click();
    await expect(gate.locator('.gmsg.info')).toContainText('Pass scanned. Type the plate');
    expect(await camerasOn(gate)).toBe(0);
    const car = plate();
    await gate.fill('#gate-plate', car);
    await gate.getByRole('button', { name: 'Check pass' }).click();
    await expect(gate.locator('.gresult .gh')).toHaveText('Allowed');
    await expect(gate.locator('.gresult')).toContainText('Visitor pass');

    // With the plate typed first, the scan checks the pass by itself.
    await gate.getByRole('button', { name: 'Clear' }).click();
    await gate.fill('#gate-plate', car);
    await scanButton(gate).click();
    await expect(gate.locator('.gresult .gh')).toHaveText('Allowed');
    await gate.getByRole('button', { name: 'Let in' }).click();
    await expect(gate.locator('.gmsg.ok')).toContainText('Entry recorded');
    expect(await camerasOn(gate)).toBe(0);

    await expect(gate.locator('#gate-plate')).toHaveValue('');
    // One entry only, so the same pass is refused now.
    await gate.fill('#gate-plate', plate());
    await scanButton(gate).click();
    await expect(gate.locator('.gmsg.err')).toContainText('No active pass');
    // The refusals by the server are logged by the browser; a camera or script stopped by a policy would be too.
    expect(problems.filter((p) => !/status of 40[0-9]/.test(p))).toEqual([]);
    await ctx.close();
  } finally {
    await phone.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with the reader built into the browser: a foreign code opens nothing, and the camera stops when closed or out of sight', async ({
  page,
}) => {
  await watchCamera(page);
  await page.addInitScript(() => {
    class Reader {
      static getSupportedFormats = async () => ['qr_code'];
      detect = async () => [{ rawValue: `https://evil.example/p/${'A'.repeat(43)}` }];
    }
    Object.assign(window, { BarcodeDetector: Reader });
  });
  await startDemo(page);
  await page.goto('/gate');
  await page.waitForLoadState('networkidle');
  const asked: string[] = [];
  page.on('request', (r) => asked.push(r.url()));

  await scanButton(page).click();
  await expect(page.locator('.gscan video')).toBeVisible();
  await expect(page.locator('.gscan p')).toContainText('not a visitor pass of this site');
  expect(await camerasOn(page)).toBe(1);
  const over = await page.evaluate(() => {
    const d = document.documentElement;
    return d.scrollWidth - d.clientWidth;
  });
  expect(over).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: 'Close the camera' }).click();
  await expect(page.locator('.gscan')).toHaveCount(0);
  expect(await camerasOn(page)).toBe(0);

  await scanButton(page).click();
  await expect.poll(() => camerasOn(page)).toBe(1);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('.gscan')).toHaveCount(0);
  expect(await camerasOn(page)).toBe(0);

  expect(new URL(page.url()).pathname).toBe('/gate');
  expect(asked.filter((u) => u.includes('evil') || u.includes('pass-check'))).toEqual([]);
});

for (const [name, text] of [
  ['NotFoundError', 'No camera found'],
  ['NotAllowedError', 'The camera is not allowed'],
] as const)
  test(`the six-digit code still works after ${name}`, async ({ page }) => {
    await page.addInitScript((n) => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('', n);
      };
    }, name);
    await startDemo(page);
    await page.goto('/gate');
    await scanButton(page).click();
    await expect(page.locator('.gmsg.err')).toContainText(text);
    await expect(page.locator('.gmsg.err')).toContainText('six-digit code');
    await expect(page.locator('.gscan')).toHaveCount(0);
    await page.fill('#gate-plate', plate());
    await page.fill('#pass-code', '000000');
    await expect(page.getByRole('button', { name: 'Check pass' })).toBeEnabled();
  });
