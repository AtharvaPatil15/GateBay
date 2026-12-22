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

export interface SendResult {
  sent: number;
  failed: boolean;
}

/**
 * Sends the queue in order. Entries and exits go to the batch endpoint, which treats a repeat as a duplicate, so
 * a retry after a lost answer is safe. Turn-aways go one by one. Stops at the first network failure.
 */
export async function flush(csrf: string): Promise<SendResult> {
  const all = (await pending()).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  let sent = 0;
  const post = async (url: string, body: unknown) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf': csrf },
      body: JSON.stringify(body),
    });
    if (res.status === 401 || res.status === 403) throw new Error('auth');
    if (!res.ok) throw new Error('server');
    return res.json();
  };
  try {
    for (let i = 0; i < all.length;) {
      const e = all[i]!;
      if (e.kind === 'refusal') {
        await post('/api/gate/refusals', {
          clientEventId: e.clientEventId,
          gateId: e.gateId,
          plate: e.plate,
          occurredAt: e.occurredAt,
        });
        await remove(e.seq!);
        sent++;
        i++;
        continue;
      }
      const chunk: QueuedEvent[] = [];
      while (i < all.length && all[i]!.kind === 'event' && chunk.length < 100)
        chunk.push(all[i++]!);
      await post('/api/gate/batch', {
        events: chunk.map(({ seq: _s, kind: _k, ...rest }) => rest),
      });
      for (const c of chunk) await remove(c.seq!);
      sent += chunk.length;
    }
    return { sent, failed: false };
  } catch {
    return { sent, failed: true };
  }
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
  await run(KV, 'readwrite', (s) => s.clear());
}
