/**
 * Regenerates the README pictures from the running demo (npm run dev, DEMO_MODE=true):
 *   node tools/capture-media.mjs [baseUrl]
 * Writes docs/media/*.png, the link preview apps/web/public/og.png, and docs/media/unknown-car.gif (needs ffmpeg on
 * the PATH for the GIF).
 * Everything shown is synthetic data from a fresh private sandbox.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { chromium } from '@playwright/test';

const base = process.argv[2] ?? 'http://127.0.0.1:3000';
const out = 'docs/media';
const tmp = '.local/video';
mkdirSync(out, { recursive: true });
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });

const pause = (p, ms) => p.waitForTimeout(ms);
/** The answer sits below the fold at this height, so bring all of it into the picture. */
const showAnswer = async (p) => {
  await p.locator('.gresult').waitFor();
  await p.locator('.gresult').evaluate((el) => {
    window.scrollTo({ top: el.getBoundingClientRect().bottom + window.scrollY - innerHeight + 24 });
  });
};
const browser = await chromium.launch();

// ---- one recorded run of the unknown-car scenario, with stills taken on the way
const ctx = await browser.newContext({
  baseURL: base,
  viewport: { width: 1100, height: 700 },
  recordVideo: { dir: tmp, size: { width: 1100, height: 700 } },
});
// The Next.js development badge is not part of the product, so keep it out of the pictures.
await ctx.addInitScript(() => {
  setInterval(() => document.querySelectorAll('nextjs-portal').forEach((n) => n.remove()), 100);
});
const page = await ctx.newPage();
await page.goto('/demo');
await pause(page, 1200);
await page.screenshot({ path: `${out}/01-demo-start.png` });
await page.getByRole('button', { name: 'Start the demo' }).click();
await page.waitForURL(/\/gate/, { timeout: 30_000 });
await pause(page, 1000);

const plate = 'MH01ZZ' + String(Math.floor(1000 + Math.random() * 9000));
await page.locator('#gate-plate').pressSequentially('KA47K7489', { delay: 70 });
await page.getByRole('button', { name: 'Check', exact: true }).click();
await showAnswer(page);
await pause(page, 1400);
await page.screenshot({ path: `${out}/02-guard-allowed.png` });
await page.getByRole('button', { name: 'Let in' }).click();
await pause(page, 1200);
const clear = page.getByRole('button', { name: 'Clear' });
if (await clear.isVisible()) await clear.click();
await pause(page, 500);

await page.locator('#gate-plate').pressSequentially(plate, { delay: 70 });
await page.getByRole('button', { name: 'Check', exact: true }).click();
await showAnswer(page);
await pause(page, 1400);
await page.selectOption('#ask-purpose', 'Delivery');
await page.screenshot({ path: `${out}/03-guard-unknown.png` });
await page.getByRole('button', { name: 'Ask the company' }).click();
await pause(page, 1500);

await page.goto('/demo/outbox');
await pause(page, 1200);
await page.screenshot({ path: `${out}/04-outbox.png` });
const email = page.locator('pre').filter({ hasText: 'approve or decline' }).first();
const found = (await email.innerText()).match(/https?:\/\/\S+\/r\/\S+/);
if (!found)
  throw new Error(
    'No approval link in the outbox email. Is the demo seeded and the unknown plate (KA47K7489) still unregistered?',
  );
const link = found[0].replace(/^https?:\/\/[^/]+/, base);

// the company's phone: the link page at a narrow width, in the same recording
await page.setViewportSize({ width: 420, height: 700 });
await page.goto(link);
await pause(page, 1400);
await page.screenshot({ path: `${out}/05-approval-link-mobile.png` });
await page.getByRole('button', { name: 'Approve' }).click();
await pause(page, 1600);

await page.setViewportSize({ width: 1100, height: 700 });
await page.goto('/gate');
await page.locator('#gate-plate').pressSequentially(plate, { delay: 70 });
await page.getByRole('button', { name: 'Check', exact: true }).click();
await showAnswer(page);
await pause(page, 1600);
await page.getByRole('button', { name: 'Let in' }).click();
await pause(page, 1400);

// ---- the other two roles, wide, for stills
await page.setViewportSize({ width: 1440, height: 900 });
await page.getByRole('button', { name: 'Company admin' }).click();
await page.waitForURL(/\/(vehicles|inbox|requests)/);
await pause(page, 1000);
await page.goto('/requests');
await pause(page, 1000);
await page.screenshot({ path: `${out}/06-company-requests.png` });
await page.getByRole('button', { name: 'Building manager' }).click();
await page.waitForURL(/\/overview/);
await pause(page, 1500);
await page.screenshot({ path: `${out}/07-manager-overview.png` });
const overview = await page.screenshot({
  clip: { x: 0, y: 73, width: 1440, height: 827 }, // without the demo bar
});
await page.goto('/companies');
await pause(page, 1000);
await page.screenshot({ path: `${out}/08-manager-companies.png` });

await ctx.close();

// ---- the link preview: the overview under the name, in the app's own font
const card = await browser.newContext({
  baseURL: base,
  viewport: { width: 1200, height: 630 },
  bypassCSP: true, // the picture is composed on an app page, so its styles are written inline
});
const og = await card.newPage();
await og.goto('/login');
await og.evaluate(
  (src) => {
    document.body.innerHTML = `
    <div style="position:fixed;inset:0;background:#171717;overflow:hidden;font-family:var(--sans)">
      <div style="position:absolute;left:48px;top:40px;font-size:46px;line-height:56px;font-weight:600;color:#fff">GateBay</div>
      <div style="position:absolute;left:48px;top:100px;font-size:25px;line-height:36px;color:#b5b5b0">Gate and parking access for office buildings</div>
      <img src="${src}" style="position:absolute;left:47px;top:158px;width:1106px;border:1px solid #3a3a3a">
    </div>`;
  },
  `data:image/png;base64,${overview.toString('base64')}`,
);
await pause(og, 500);
await og.screenshot({ path: 'apps/web/public/og.png' });
await browser.close();

// ---- video to a small GIF
const webm = readdirSync(tmp).find((f) => f.endsWith('.webm'));
if (!webm) throw new Error('no video was recorded');
renameSync(`${tmp}/${webm}`, `${tmp}/run.webm`);
const palette = `${tmp}/palette.png`;
const vf = 'fps=8,scale=800:-1:flags=lanczos';
let r = spawnSync(
  'ffmpeg',
  ['-y', '-i', `${tmp}/run.webm`, '-vf', `${vf},palettegen=max_colors=96`, palette],
  { stdio: 'inherit' },
);
if (r.status === 0)
  r = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      `${tmp}/run.webm`,
      '-i',
      palette,
      '-lavfi',
      `${vf}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4`,
      `${out}/unknown-car.gif`,
    ],
    { stdio: 'inherit' },
  );
console.log(r.status === 0 ? 'done' : 'GIF step failed (is ffmpeg on the PATH?)');
