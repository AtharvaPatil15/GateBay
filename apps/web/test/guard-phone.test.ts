import { createHash, generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../src/server/auth/types';
import { GET as boardRoute } from '../src/app/api/gate/board/route';
import { GET as cacheRoute } from '../src/app/api/gate/cache/route';
import { POST as eventsRoute } from '../src/app/api/gate/events/route';
import { GET as insideRoute } from '../src/app/api/gate/inside/route';
import { POST as keyRoute } from '../src/app/api/gate/key/route';
import { POST as lookupRoute } from '../src/app/api/gate/lookup/route';
import { POST as revokedRoute } from '../src/app/api/gate/revoked/route';
import { makeSend, type Send } from '../src/app/gate/send';
import { proofText } from '../src/lib/proof';
import { GateService } from '../src/server/gate';
import { PROOF_WINDOW_MS, readPublicKey } from '../src/server/proof';
import { ID, PASSWORD, setup, signIn, type Fixture } from './helpers';

/**
 * Known issues 17 and 21 through the real routes and the database: a copied guard cookie is no use without the key of
 * the browser it came from, and a phone whose device was revoked can still hand over what it holds.
 */
const now = vi.hoisted(() => ({ cookie: '', services: {} as object }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: now.cookie }) }),
  headers: async () => new Headers(),
}));
vi.mock('../src/server/container', () => ({ services: () => now.services }));

const SITE = 'http://gate.test';
const ROUTES: Record<string, (req: Request) => Promise<Response>> = {
  '/api/gate/board': boardRoute,
  '/api/gate/cache': cacheRoute,
  '/api/gate/events': eventsRoute,
  '/api/gate/inside': insideRoute,
  '/api/gate/key': keyRoute,
  '/api/gate/lookup': lookupRoute,
  '/api/gate/revoked': revokedRoute,
};
/** The server's clock minus the phone's. Moves what the server thinks the time is, and what its answers say. */
let serverAhead = 0;
/** What fetch does in the page: this site's origin, the cookie, and the route that answers. */
async function browserFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const phoneNow = Date.now;
  const headers = new Headers(init.headers);
  headers.set('host', 'gate.test');
  if (init.method === 'POST') headers.set('origin', SITE);
  const req = new Request(SITE + path, { ...init, headers });
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => phoneNow() + serverAhead);
  try {
    const res = await ROUTES[new URL(req.url).pathname]!(req);
    res.headers.set('date', new Date(Date.now()).toUTCString());
    return res;
  } finally {
    clock.mockRestore();
  }
}

let f: Fixture;
let mgr: AuthContext;
let guard: AuthContext;
let deviceId = '';

const newKey = () =>
  crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
/** The page of one browser: its own key, and the per-session token, which anyone with the cookie can read. */
function page(pair = newKey(), register = true): Send {
  return makeSend({ csrf: guard.csrf, signed: true, register, key: () => pair });
}
const get = (send: Send, path: string) => send(path, { method: 'GET' });
const post = (send: Send, path: string, body: unknown) =>
  send(path, { method: 'POST', body: JSON.stringify(body) });
const codeOf = async (res: Response) => [
  res.status,
  ((await res.json()) as { error?: { code: string } }).error?.code,
];

beforeAll(async () => {
  f = await setup();
  now.services = { auth: f.auth, gate: new GateService(f.db) };
});
beforeEach(async () => {
  serverAhead = 0;
  vi.stubGlobal('fetch', browserFetch);
  mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
  const d = await f.auth.registerDevice(mgr, 'Gate phone');
  deviceId = d.deviceId;
  const g = await signIn(f, 'guard.a@example.com', d.key);
  guard = g.ctx;
  now.cookie = g.token;
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => f.close());

describe('a guard session belongs to one browser (known issue 17)', () => {
  it('answers the browser it was started in, reads and changes alike', async () => {
    const send = page();
    for (const p of ['/api/gate/board', '/api/gate/inside', '/api/gate/cache'])
      expect([p, (await get(send, p)).status]).toEqual([p, 200]);
    const look = await post(send, '/api/gate/lookup', { plate: 'MH12AB1001', gateId: ID.gateA });
    expect(look.status).toBe(200);
    const saved = await f.admin.query(
      `SELECT actor_id FROM audit_log WHERE action = 'auth.session_key_registered' AND subject_id = $1`,
      [guard.sessionId],
    );
    expect(saved.rows).toEqual([{ actor_id: ID.guardA }]);
  });

  it('gives a copied cookie nothing: no signature, another key, or a key of its own', async () => {
    await get(page(), '/api/gate/board');
    // Everything the cookie buys: the page, and so the per-session token. Not the key.
    const bare = (path: string, body?: unknown) =>
      browserFetch(path, {
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json', 'x-csrf': guard.csrf },
      });
    const event = {
      clientEventId: randomUUID(),
      gateId: ID.gateA,
      direction: 'OUT',
      plate: 'MH12AB1001',
    };
    for (const p of ['/api/gate/board', '/api/gate/inside', '/api/gate/cache'])
      expect(await codeOf(await bare(p))).toEqual([401, 'proof_missing']);
    expect(await codeOf(await bare('/api/gate/events', event))).toEqual([401, 'proof_missing']);

    const thief = page();
    expect(await codeOf(await get(thief, '/api/gate/cache'))).toEqual([401, 'proof_key_taken']);
    const forger = page(newKey(), false);
    expect(await codeOf(await post(forger, '/api/gate/events', event))).toEqual([
      401,
      'proof_invalid',
    ]);
    const seen = await f.admin.query(`SELECT 1 FROM gate_event WHERE client_event_id = $1`, [
      event.clientEventId,
    ]);
    expect(seen.rowCount).toBe(0);
  });

  it('belongs to the browser that signed in from the first moment, before its page has asked anything', async () => {
    const d = await f.auth.registerDevice(mgr, 'Gate phone 2');
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const who = { email: 'guard.a@example.com', password: PASSWORD, deviceKey: d.key };
    const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
    const r = await f.fresh().login({ ...who, publicKey });
    if (r.step !== 'done') throw new Error('sign-in did not finish');
    now.cookie = r.token;
    guard = (await f.auth.authenticate(r.token))!;
    expect(guard.proofKey).toBe(publicKey);
    expect(await codeOf(await get(page(), '/api/gate/cache'))).toEqual([401, 'proof_key_taken']);
    // The sign-in form sends the field empty when its script has not run: no session then, rather than an unbound one.
    for (const bad of ['', 'none'])
      await expect(f.fresh().login({ ...who, publicKey: bad })).rejects.toMatchObject({
        code: 'browser_key_missing',
      });
  });

  it('answers nothing before a key is registered (a demo session, or one from before this rule)', async () => {
    const early = page(newKey(), false);
    expect(await codeOf(await get(early, '/api/gate/inside'))).toEqual([401, 'proof_unregistered']);
  });

  it('takes the same key again after a reload, and only a new sign-in after the key is lost', async () => {
    const pair = newKey();
    expect((await get(page(pair), '/api/gate/board')).status).toBe(200);
    expect((await get(page(pair), '/api/gate/board')).status).toBe(200);
    expect(await codeOf(await get(page(), '/api/gate/board'))).toEqual([401, 'proof_key_taken']);
  });

  it('works on a phone with a wrong clock', async () => {
    const send = page();
    serverAhead = 3 * 3600_000;
    expect((await get(send, '/api/gate/board')).status).toBe(200);
    // The phone puts its clock right while the page is open.
    serverAhead = 0;
    expect((await get(send, '/api/gate/board')).status).toBe(200);
  });

  it('leaves a manager on the gate screen as before', async () => {
    const m = await signIn(f, 'mgr.a@example.com');
    now.cookie = m.token;
    const key = async (): Promise<CryptoKeyPair> => {
      throw new Error('a manager needs no key');
    };
    const send = makeSend({ csrf: m.ctx.csrf, signed: false, register: true, key });
    expect((await get(send, '/api/gate/inside')).status).toBe(200);
    const look = await post(send, '/api/gate/lookup', { plate: 'MH12AB1001', gateId: ID.gateA });
    expect(look.status).toBe(200);
    const r = await browserFetch('/api/gate/key', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf': m.ctx.csrf },
      body: JSON.stringify({ publicKey: 'x' }),
    });
    expect(await codeOf(r)).toEqual([403, 'forbidden']);
  });
});

describe('what a signature covers', () => {
  let key: KeyObject;
  beforeEach(async () => {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    key = pair.privateKey;
    await f.auth.registerSessionKey(
      guard,
      pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
    );
  });
  const body = JSON.stringify({ plate: 'MH12AB1001', gateId: ID.gateA });
  /** A lookup, sent with a signature made for something that differs from it by `made`. */
  const lookup = (made: Partial<Parameters<typeof proofText>[0]> = {}, sent = body) => {
    const p = {
      csrf: guard.csrf,
      method: 'POST',
      path: '/api/gate/lookup',
      at: Date.now(),
      bodyHash: createHash('sha256').update(body).digest('hex'),
      ...made,
    };
    const sig = sign('sha256', Buffer.from(proofText(p)), { key, dsaEncoding: 'ieee-p1363' });
    return browserFetch('/api/gate/lookup', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-csrf': guard.csrf,
        'x-proof': `${p.at}.${sig.toString('base64url')}`,
      },
      body: sent,
    }).then(codeOf);
  };

  it('is the method, the path, the body and the session', async () => {
    expect((await lookup())[0]).toBe(200);
    const bad = [401, 'proof_invalid'];
    expect(await lookup({ path: '/api/gate/pass-check' })).toEqual(bad);
    expect(await lookup({ path: '/api/gate/lookup?x=1' })).toEqual(bad);
    expect(await lookup({ method: 'GET' })).toEqual(bad);
    expect(await lookup({ csrf: mgr.csrf })).toEqual(bad);
    expect(await lookup({}, body.replace('1001', '1002'))).toEqual(bad);
  });

  it('is good for two minutes either way', async () => {
    for (const d of [-1, 1]) {
      expect((await lookup({ at: Date.now() + d * (PROOF_WINDOW_MS - 5000) }))[0]).toBe(200);
      expect(await lookup({ at: Date.now() + d * (PROOF_WINDOW_MS + 5000) })).toEqual([
        401,
        'proof_stale',
      ]);
    }
  });

  it('and the header must be well formed', async () => {
    for (const h of [
      'x',
      `${Date.now()}.`,
      `${Date.now()}.${'A'.repeat(86)}`,
      `.${'A'.repeat(86)}`,
    ])
      expect(
        await codeOf(await browserFetch('/api/gate/inside', { headers: { 'x-proof': h } })),
      ).toEqual([401, 'proof_invalid']);
  });
});

describe('the public key', () => {
  const spki = (k: KeyObject) => k.export({ format: 'der', type: 'spki' }).toString('base64url');
  it('must be a P-256 key and nothing else', () => {
    const good = spki(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey);
    expect(readPublicKey(good)).toBe(good);
    expect(good).toHaveLength(122);
    for (const bad of [
      undefined,
      {},
      '',
      'AAAA',
      good.slice(0, -4),
      spki(generateKeyPairSync('ec', { namedCurve: 'P-384' }).publicKey),
      spki(generateKeyPairSync('ed25519').publicKey),
      spki(generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey),
    ])
      expect(readPublicKey(bad)).toBeNull();
  });
});

describe('a phone whose device was revoked (known issue 21)', () => {
  const saved = (plate: string, kind: 'event' | 'refusal' = 'event', direction = 'IN') => ({
    seq: 1,
    clientEventId: randomUUID(),
    gateId: ID.gateA,
    plate,
    kind,
    direction,
    occurredAt: new Date(Date.now() - 60_000).toISOString(),
  });
  const listed = () =>
    f.admin
      .query(
        `SELECT plate_norm, direction FROM gate_sync_issue
          WHERE kind = 'REVOKED_DEVICE' AND device_id = $1 ORDER BY plate_norm`,
        [deviceId],
      )
      .then((r) => r.rows);

  it('is told so, and hands its entries to the manager with its own key', async () => {
    const pair = newKey();
    const before = page(pair);
    await get(before, '/api/gate/board');
    const events = [saved('MH12RV0001'), saved('MH12RV0002', 'event', 'OUT')];
    // Not while the device still works.
    const send = page(pair, false);
    expect(await codeOf(await post(send, '/api/gate/revoked', { events }))).toEqual([
      401,
      'unauthenticated',
    ]);
    await f.auth.revokeDevice(mgr, deviceId);

    expect(await codeOf(await get(before, '/api/gate/inside'))).toEqual([401, 'device_revoked']);
    events.push(saved('MH12RV0003', 'refusal'));
    const r = await post(send, '/api/gate/revoked', { events });
    expect([r.status, await r.json()]).toEqual([200, { ok: true }]); // nothing about what is stored
    await post(send, '/api/gate/revoked', { events });
    expect(await listed()).toEqual([
      { plate_norm: 'MH12RV0001', direction: 'IN' },
      { plate_norm: 'MH12RV0002', direction: 'OUT' },
      { plate_norm: 'MH12RV0003', direction: null },
    ]);
  });

  it('needs that key: the old cookie alone adds nothing', async () => {
    await get(page(), '/api/gate/board');
    await f.auth.revokeDevice(mgr, deviceId);
    const events = [saved('MH12RV0001')];
    const forger = page(newKey(), false);
    expect(await codeOf(await post(forger, '/api/gate/revoked', { events }))).toEqual([
      401,
      'proof_invalid',
    ]);
    const bare = makeSend({ csrf: guard.csrf, signed: false, register: false, key: newKey });
    expect(await codeOf(await post(bare, '/api/gate/revoked', { events }))).toEqual([
      401,
      'proof_missing',
    ]);
    const noToken = makeSend({ csrf: 'x', signed: true, register: false, key: newKey });
    expect(await codeOf(await post(noToken, '/api/gate/revoked', { events }))).toEqual([
      403,
      'csrf',
    ]);
    expect(await listed()).toEqual([]);
  });

  it('that never registered a key can still hand over', async () => {
    await f.auth.revokeDevice(mgr, deviceId);
    const r = await post(page(newKey(), false), '/api/gate/revoked', {
      events: [saved('MH12RV0001')],
    });
    expect(r.status).toBe(200);
    expect(await listed()).toHaveLength(1);
  });

  it('gets nothing after a plain sign-out, even if the device is revoked later', async () => {
    const send = page(newKey(), false);
    await f.auth.logout(guard);
    await f.auth.revokeDevice(mgr, deviceId);
    expect(await codeOf(await get(send, '/api/gate/inside'))).toEqual([401, 'unauthenticated']);
    expect(await codeOf(await post(send, '/api/gate/revoked', { events: [] }))).toEqual([
      401,
      'unauthenticated',
    ]);
  });

  it('refuses entries that are not what a phone saves', async () => {
    const send = page(newKey(), false);
    await f.auth.revokeDevice(mgr, deviceId);
    for (const events of [undefined, [{}], [saved('??')], Array(201).fill(saved('MH12RV0001'))])
      expect((await post(send, '/api/gate/revoked', { events })).status).toBe(400);
    expect(await listed()).toEqual([]);
  });
});
