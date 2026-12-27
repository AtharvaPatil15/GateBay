/**
 * Offline storage for the guard phone (ADR-016). Events wait in IndexedDB until they are sent. The plate list is kept
 * encrypted with a key the browser will not export, so a copied database file is not readable. It holds plates and
 * company names only, never people, and is wiped on sign-out.
 *
 * The key that signs this phone's calls is kept here too (known issue 17). It is made when someone signs in on
 * this phone and belongs to the browser, not to the person: it says nothing about anyone, is no use without a session,
 * and a phone whose device was revoked still needs it to hand over its entries. So nothing here removes it.
 */
import { lostCode } from './api';
import type { Send } from './send';

const DB = 'gatebay-gate';
const EVENTS = 'events';
const KV = 'kv';

export interface QueuedEvent {
  seq?: number;
  /** Who recorded it, at which building. Only that person sends it. Missing on entries saved before this was kept. */
  owner?: string;
  clientEventId: string;
  gateId: string;
  direction: 'IN' | 'OUT';
  plate: string;
  occurredAt: string;
  kind: 'event' | 'refusal';
  requestId?: string;
  passId?: string;
  /** The photo this plate was read from. */
  plateReadId?: string;
  /** The page load that saved it, and `clockDiff` then. Added here; neither is sent. */
  page?: string;
  clockDiff?: number;
}

const PAGE = Math.random().toString(36).slice(2);
/** The phone's clock minus the page's own steady one: it moves when the clock is set. */
const clockDiff = () => Date.now() - (performance.timeOrigin + performance.now());
/** The server, too, ignores a minute or less. */
const CLOCK_SLACK_MS = 60_000;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore(EVENTS, { keyPath: 'seq', autoIncrement: true });
      r.result.createObjectStore(KV);
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function run<T>(
  store: string,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export const enqueue = (e: QueuedEvent) =>
  run(EVENTS, 'readwrite', (s) => s.add({ ...e, page: PAGE, clockDiff: clockDiff() }));
export const pending = () => run<QueuedEvent[]>(EVENTS, 'readonly', (s) => s.getAll());
export const remove = (seq: number) => run(EVENTS, 'readwrite', (s) => s.delete(seq));

/** The entries of this person, in the order they were made, and how many of other people wait beside them. */
export async function waiting(owner: string): Promise<{ mine: QueuedEvent[]; others: number }> {
  const all = (await pending()).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const mine = all.filter((e) => (e.owner ?? owner) === owner);
  return { mine, others: all.length - mine.length };
}

export interface Rejected {
  plate: string;
  status: string;
}
export interface SendResult {
  sent: number;
  /** Network or server trouble: the queue is kept and tried again later. */
  failed: boolean;
  /** The session ended: the guard must sign in again; the queue is kept. */
  signedOut: boolean;
  /** This page is from an earlier sign-in: it has to be loaded again, and the queue is kept. */
  stale?: true;
  /** Why the session ended, when it did. */
  why?: string;
  /** Events the server refused for good. They are removed from the queue and shown to the guard. */
  rejected: Rejected[];
}

/** Results that mean "try again later" rather than "this event is wrong". */
const KEEP = new Set(['rejected_conflict']);

/** Refusals that say "not now": they never mean the entry itself is wrong. */
const LATER = new Set([408, 425, 429]);

const BATCH = 100;

interface Answer {
  results?: { status: string }[];
  error?: { code?: unknown };
}

/** Our own server's word on a request. Throws when there is none yet: offline, busy, or something else answered. */
async function ask(send: Send, path: string, body: unknown) {
  const res = await send(path, { method: 'POST', body: JSON.stringify(body) });
  if (res.status >= 500 || LATER.has(res.status)) throw new Error('later');
  const json = (await res.json().catch(() => null)) as Answer | null;
  if (!json || (!res.ok && typeof json.error?.code !== 'string')) throw new Error('later');
  return { ok: res.ok, status: res.status, json };
}

let turn: Promise<unknown> = Promise.resolve();
/** One sync at a time, across tabs where the browser can do that, so no entry is on its way twice at once. */
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks)
    return navigator.locks.request('gatebay-sync', work) as Promise<T>;
  const next = turn.then(work);
  turn = next.catch(() => undefined);
  return next;
}

export const flush = (send: Send, owner: string): Promise<SendResult> =>
  oneAtATime(() => sendQueue(send, owner));

/**
 * What to say about the clock an entry was saved with, beyond `sentAt`, which corrects a clock that was as wrong then
 * as now. `ahead` is our server's time minus the phone's.
 */
async function clockOf(
  e: { page?: string | undefined; clockDiff?: number | undefined },
  ahead: () => Promise<number>,
) {
  // Another page load has another steady clock: nothing to compare with.
  if (e.page !== PAGE) return { clockUncertain: true };
  const moved = clockDiff() - e.clockDiff!;
  if (Math.abs(moved) <= CLOCK_SLACK_MS) return {};
  const shift = Math.round((await ahead()) + moved);
  // The clock was right when the entry was saved, and was set wrong afterwards.
  if (Math.abs(shift) <= CLOCK_SLACK_MS) return { clockShiftMs: 0 };
  // In many browsers the steady clock stops while the phone sleeps, which looks the same as a clock set forward. Only
  // a move back is certainly the clock.
  if (moved > 0) return {};
  return Number.isNaN(shift) ? { clockUncertain: true } : { clockShiftMs: shift };
}

/**
 * Sends the queue in order, however old: the phone's clock may be wrong, so the server alone says what is too old, and
 * lists it for the manager. Entries and exits go to the batch endpoint, which treats a repeat as a duplicate, so a
 * retry after a lost answer is safe. Each event's own result is read: an event the server refuses for good is taken
 * out of the queue and reported, so one bad event never blocks the ones behind it. A 401 or 403 stops the run and
 * keeps everything. Turn-aways go one by one.
 *
 * An entry is only ever removed on our own server's word: a JSON answer to it, or a JSON error with a code. Anything
 * else (a busy proxy, a Wi-Fi sign-in page, an answer that was cut short) keeps the queue for the next try.
 */
async function sendQueue(send: Send, owner: string): Promise<SendResult> {
  const all = (await waiting(owner)).mine;
  const out: SendResult = { sent: 0, failed: false, signedOut: false, rejected: [] };
  const post = async (path: string, body: unknown) => {
    const r = await ask(send, path, body);
    // Signed in again since this page was loaded: the session is fine, the page is not.
    if (r.status === 403 && r.json.error?.code === 'csrf') throw new Error('stale');
    if (r.status === 401 || r.status === 403) {
      out.why = lostCode(r.json.error!.code as string);
      throw new Error('auth');
    }
    return r;
  };
  // Asked for only when an entry needs it, and then once: the Date header of any answer of our server.
  let asked: Promise<number> | undefined;
  const ahead = () =>
    (asked ??= send('/api/health', { method: 'GET' }).then(
      (res) => Date.parse(res.headers.get('date') ?? '') - Date.now(),
    ));
  const sentAt = () => new Date(Date.now()).toISOString();
  try {
    // Entries before this position are sent one at a time, to find the one that made the server refuse a whole batch.
    let singleUntil = 0;
    for (let i = 0; i < all.length;) {
      const e = all[i]!;
      if (e.kind === 'refusal') {
        const { clockShiftMs } = await clockOf(e, ahead);
        const r = await post('/api/gate/refusals', {
          clientEventId: e.clientEventId,
          gateId: e.gateId,
          plate: e.plate,
          occurredAt: e.occurredAt,
          replay: true,
          sentAt: sentAt(),
          ...(clockShiftMs === undefined ? {} : { clockShiftMs }),
          ...(e.plateReadId ? { plateReadId: e.plateReadId } : {}),
        });
        await remove(e.seq!);
        if (r.ok) out.sent++;
        else out.rejected.push({ plate: e.plate, status: 'invalid' });
        i++;
        continue;
      }
      const chunk: QueuedEvent[] = [];
      const start = i;
      const max = i < singleUntil ? 1 : BATCH;
      while (i < all.length && all[i]!.kind === 'event' && chunk.length < max)
        chunk.push(all[i++]!);
      const events = await Promise.all(
        chunk.map(async ({ seq: _s, kind: _k, owner: _o, page, clockDiff, ...rest }) => ({
          ...rest,
          ...(await clockOf({ page, clockDiff }, ahead)),
        })),
      );
      const r = await post('/api/gate/batch', { sentAt: sentAt(), events });
      if (!r.ok && chunk.length > 1) {
        singleUntil = i;
        i = start;
        continue;
      }
      for (const [n, c] of chunk.entries()) {
        const status = r.ok ? r.json.results?.[n]?.status : 'invalid';
        if (!status || KEEP.has(status)) {
          out.failed = true;
          continue;
        }
        await remove(c.seq!);
        if (status === 'accepted' || status === 'accepted_flagged' || status === 'duplicate')
          out.sent++;
        else out.rejected.push({ plate: c.plate, status });
      }
      if (out.failed) break;
    }
  } catch (e) {
    const why = (e as Error).message;
    if (why === 'auth') out.signedOut = true;
    else if (why === 'stale') out.stale = true;
    else out.failed = true;
  }
  return out;
}

/**
 * The device was revoked: the server takes nothing more from this phone, except the entries it still holds, which go to
 * the manager to look at (PRD FR-3). An entry leaves the phone only when the server says it has it.
 */
export const handOver = (send: Send, owner: string) => oneAtATime(() => handOverQueue(send, owner));

async function handOverQueue(send: Send, owner: string): Promise<{ handed: number; left: number }> {
  // Oldest first, because that is what the server keeps of a batch it has no room for.
  const all = (await waiting(owner)).mine.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  let handed = 0;
  let size = BATCH;
  try {
    for (let i = 0; i < all.length;) {
      const chunk = all.slice(i, i + size);
      const r = await ask(send, '/api/gate/revoked', {
        events: chunk.map(({ owner: _o, page: _p, clockDiff: _d, ...rest }) => rest),
      });
      if (r.ok) {
        for (const e of chunk) await remove(e.seq!);
        handed += chunk.length;
      } else if (r.json.error?.code === 'revoked_full' && chunk.length > 1) {
        // The server may have kept a part, and does not say which. A repeat is recognised there, so smaller batches
        // find out, and the guard is told the right number.
        size = Math.ceil(chunk.length / 2);
        continue;
      } else if (r.status !== 400) {
        break; // the limit of this device is reached, or this browser lost its key: the rest would fare no better
      } else if (chunk.length > 1) {
        size = 1; // one entry the server refuses must not hold back the others
        continue;
      }
      i += chunk.length;
    }
  } catch {
    /* tried again with the next sync */
  }
  return { handed, left: all.length - handed };
}

/**
 * Marks the phone for the person signed in on it. When that changes, the saved plate list and its key go. Unsent entries
 * stay, each with its owner, so that nobody else can send or remove them.
 */
export async function claim(owner: string): Promise<void> {
  const db = await open();
  // One transaction, so two callers at once cannot both find another owner and remove what the first one just saved.
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([EVENTS, KV], 'readwrite');
    const kv = tx.objectStore(KV);
    const current = kv.get('owner');
    current.onsuccess = () => {
      const before = current.result as string | undefined;
      if (before === owner) return;
      if (before !== undefined) {
        const events = tx.objectStore(EVENTS);
        const all = events.getAll();
        all.onsuccess = () => {
          for (const e of all.result as QueuedEvent[])
            if (!e.owner) events.put({ ...e, owner: before });
        };
      }
      kv.delete('key');
      kv.delete('plates');
      kv.put(owner, 'owner');
    };
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

// ---------------------------------------------------------------- the key that signs this phone's calls

export async function proofKey(): Promise<CryptoKeyPair> {
  const saved = () => run<CryptoKeyPair | undefined>(KV, 'readonly', (s) => s.get('proof'));
  const have = await saved();
  if (have) return have;
  const made = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ]);
  // Two tabs can get here together: add() refuses the second key, and both then use the one that was kept.
  await run(KV, 'readwrite', (s) => s.add(made, 'proof')).catch(() => undefined);
  return (await saved()) ?? made;
}

// ---------------------------------------------------------------- encrypted plate list

type Entry = { plate: string; company: string };

async function key(create: boolean): Promise<CryptoKey | null> {
  const k = await run<CryptoKey | undefined>(KV, 'readonly', (s) => s.get('key'));
  if (k) return k;
  if (!create) return null;
  const nk = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  await run(KV, 'readwrite', (s) => s.put(nk, 'key'));
  return nk;
}

export async function saveCache(list: Entry[]): Promise<void> {
  const k = (await key(true))!;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(list));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, data);
  await run(KV, 'readwrite', (s) => s.put({ iv, ct, at: Date.now() }, 'plates'));
}

export async function loadCache(): Promise<Map<string, string> | null> {
  const k = await key(false);
  const blob = await run<{ iv: Uint8Array; ct: ArrayBuffer } | undefined>(KV, 'readonly', (s) =>
    s.get('plates'),
  );
  if (!k || !blob) return null;
  try {
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: blob.iv as BufferSource },
      k,
      blob.ct,
    );
    const list = JSON.parse(new TextDecoder().decode(pt)) as Entry[];
    return new Map(list.map((e) => [e.plate, e.company]));
  } catch {
    return null;
  }
}

/**
 * Sign-out and revocation: the list and its key go, so nothing readable stays behind. Unsent events stay for their
 * owner's next sign-in.
 */
export async function wipeCache(): Promise<void> {
  await run(KV, 'readwrite', (s) => s.delete('key'));
  await run(KV, 'readwrite', (s) => s.delete('plates'));
}
