/**
 * Load test for the gate lookup (NFR-1: p95 under 300 ms excluding image reading). Starts a demo sandbox in a real
 * browser (to get a real guard session), then fires lookups from several workers at once and prints the timings.
 * Usage: node tools/load.mjs [baseUrl] [requests] [concurrency]   (the app must run with DEMO_MODE=true)
 * Run it against a production build (`next build`, `next start`), not `next dev`.
 */
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chromium } from '@playwright/test';

const base = process.argv[2] ?? 'http://127.0.0.1:3000';
const total = Number(process.argv[3] ?? 2000);
const conc = Number(process.argv[4] ?? 20);

const br = await chromium.launch();
const ctx = await br.newContext();
const page = await ctx.newPage();
// The session belongs to whoever registers a key first (known issue 17). This script signs the calls, so the page must not.
await page.route('**/api/gate/key', (r) => r.abort());
await page.goto(`${base}/demo`);
await page.getByRole('button', { name: 'Start the demo' }).click();
await page.waitForURL(/\/gate/);
const csrf = await page.locator('input[name=csrf]').first().getAttribute('value');
const cookies = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
await br.close();

const headers = {
  'content-type': 'application/json',
  origin: base,
  cookie: cookies,
  'x-csrf': csrf,
};
const key = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const registered = await fetch(`${base}/api/gate/key`, {
  method: 'POST',
  headers,
  body: JSON.stringify({
    publicKey: key.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
  }),
});
if (!registered.ok) throw new Error(`the key was not registered: ${await registered.text()}`);
/** The same text as apps/web/src/lib/proof.ts, which plain Node cannot import. */
function signed(method, path, body = '') {
  const at = Date.now();
  const hash = createHash('sha256').update(body).digest('hex');
  const text = ['gatebay-proof-1', csrf, method, path, String(at), hash].join('\n');
  const sig = sign('sha256', Buffer.from(text), {
    key: key.privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return { ...headers, 'x-proof': `${at}.${sig.toString('base64url')}` };
}
const board = await (
  await fetch(`${base}/api/gate/board`, { headers: signed('GET', '/api/gate/board') })
).json();
const gateId = board.gates[0].id;
// A mix: plates the building knows, plates it does not, near-misses.
const plates = [
  'KA47K7489',
  'GJ18X4169',
  'TS26VD1663',
  'MH01ZZ0001',
  'DL21F9097',
  'KA47K7488',
  'XX99XX9999',
];

const times = [];
let failed = 0;
let next = 0;
async function worker() {
  while (next < total) {
    const i = next++;
    const t = performance.now();
    const body = JSON.stringify({ gateId, plate: plates[i % plates.length] });
    const r = await fetch(`${base}/api/gate/lookup`, {
      method: 'POST',
      headers: signed('POST', '/api/gate/lookup', body),
      body,
    }).catch(() => null);
    const ms = performance.now() - t;
    if (!r || !r.ok) {
      failed++;
      await r?.arrayBuffer().catch(() => undefined);
    } else {
      await r.arrayBuffer();
      times.push(ms);
    }
  }
}
const t0 = performance.now();
await Promise.all(Array.from({ length: conc }, worker));
const secs = (performance.now() - t0) / 1000;
times.sort((a, b) => a - b);
const q = (p) => times[Math.min(times.length - 1, Math.floor(times.length * p))]?.toFixed(1);
console.log(
  JSON.stringify({
    requests: total,
    concurrency: conc,
    ok: times.length,
    failed,
    seconds: +secs.toFixed(1),
    perSecond: Math.round(total / secs),
    p50_ms: q(0.5),
    p95_ms: q(0.95),
    p99_ms: q(0.99),
    max_ms: times.at(-1)?.toFixed(1),
  }),
);
