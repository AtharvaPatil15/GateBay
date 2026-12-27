/**
 * Offline storage for the guard phone (ADR-016). Events wait in IndexedDB until they are sent. The plate list is kept
 * encrypted with a key the browser will not export, so a copied database file is not readable. It holds plates and
 * company names only, never people, and is wiped on sign-out.
 */
const DB = 'gatebay-gate';
const EVENTS = 'events';
const KV = 'kv';

export const MAX_AGE_MS = 72 * 3600 * 1000;

export interface QueuedEvent {
  seq?: number;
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
}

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

export const enqueue = (e: QueuedEvent) => run(EVENTS, 'readwrite', (s) => s.add(e));
export const pending = () => run<QueuedEvent[]>(EVENTS, 'readonly', (s) => s.getAll());
export const remove = (seq: number) => run(EVENTS, 'readwrite', (s) => s.delete(seq));

/** Events too old to send are dropped locally and counted, so the guard is told rather than left waiting. */
export async function dropExpired(now = Date.now()): Promise<number> {
  const all = await pending();
  let n = 0;
  for (const e of all) {
    if (now - Date.parse(e.occurredAt) > MAX_AGE_MS && e.seq !== undefined) {
      await remove(e.seq);
      n++;
    }
  }
  return n;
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
  /** Events the server refused for good. They are removed from the queue and shown to the guard. */
  rejected: Rejected[];
}

/** Results that mean "try again later" rather than "this event is wrong". */
const KEEP = new Set(['rejected_conflict']);

/** Refusals that say "not now": they never mean the entry itself is wrong. */
const LATER = new Set([408, 425, 429]);

const BATCH = 100;

/**
 * Sends the queue in order. Entries and exits go to the batch endpoint, which treats a repeat as a duplicate, so a
 * retry after a lost answer is safe. Each event's own result is read: an event the server refuses for good is taken
 * out of the queue and reported, so one bad event never blocks the ones behind it. A 401 or 403 stops the run and
 * keeps everything. Turn-aways go one by one.
 *
 * An entry is only ever removed on our own server's word: a JSON answer to it, or a JSON error with a code. Anything
 * else (a busy proxy, a Wi-Fi sign-in page, an answer that was cut short) keeps the queue for the next try.
 */
export async function flush(csrf: string): Promise<SendResult> {
  const all = (await pending()).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const out: SendResult = { sent: 0, failed: false, signedOut: false, rejected: [] };
  const post = async (url: string, body: unknown) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf': csrf },
      body: JSON.stringify(body),
    });
    if (res.status >= 500 || LATER.has(res.status)) throw new Error('later');
    const json = (await res.json().catch(() => null)) as {
      results?: { status: string }[];
      error?: { code?: unknown };
    } | null;
    if (!json || (!res.ok && typeof json.error?.code !== 'string')) throw new Error('later');
    if (res.status === 401 || res.status === 403) throw new Error('auth');
    return { ok: res.ok, json };
  };
  try {
    // Entries before this position are sent one at a time, to find the one that made the server refuse a whole batch.
    let singleUntil = 0;
    for (let i = 0; i < all.length;) {
      const e = all[i]!;
      if (e.kind === 'refusal') {
        const r = await post('/api/gate/refusals', {
          clientEventId: e.clientEventId,
          gateId: e.gateId,
          plate: e.plate,
          occurredAt: e.occurredAt,
          replay: true,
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
      const r = await post('/api/gate/batch', {
        events: chunk.map(({ seq: _s, kind: _k, ...rest }) => rest),
      });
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
    if ((e as Error).message === 'auth') out.signedOut = true;
    else out.failed = true;
  }
  return out;
}

/** The queue belongs to one person at one building; anyone else signing in on this phone starts clean. */
export async function claim(owner: string): Promise<void> {
  const current = await run<string | undefined>(KV, 'readonly', (s) => s.get('owner'));
  if (current === owner) return;
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([EVENTS, KV], 'readwrite');
    tx.objectStore(EVENTS).clear();
    tx.objectStore(KV).clear();
    tx.objectStore(KV).put(owner, 'owner');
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

/** Sign-out and revocation: the key and the list go, so nothing readable stays behind. */
export async function wipeCache(): Promise<void> {
  const owner = await run<string | undefined>(KV, 'readonly', (s) => s.get('owner'));
  await run(KV, 'readwrite', (s) => s.clear());
  // Unsent events stay for the same person's next sign-in; the owner mark keeps anyone else from sending them.
  if (owner) await run(KV, 'readwrite', (s) => s.put(owner, 'owner'));
}
