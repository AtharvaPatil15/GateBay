import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  claim,
  enqueue,
  flush,
  handOver,
  pending,
  waiting,
  type QueuedEvent,
} from '../src/app/gate/offline';
import type { Send } from '../src/app/gate/send';

/** Just enough of IndexedDB for the queue and its marks: rows in memory, answers on the next turn of the loop. */
function memoryDb() {
  const rows = new Map<number, QueuedEvent>();
  const kv = new Map<string, unknown>();
  let next = 1;
  const request = (result: unknown) => {
    const r: { result: unknown; onsuccess?: () => void } = { result };
    setTimeout(() => r.onsuccess?.());
    return r;
  };
  const stores = {
    events: {
      add: (e: QueuedEvent) => {
        rows.set(next, { ...e, seq: next });
        return request(next++);
      },
      put: (e: QueuedEvent) => request(void rows.set(e.seq!, { ...e })),
      getAll: () => request([...rows.values()]),
      delete: (seq: number) => request(void rows.delete(seq)),
    },
    kv: {
      get: (key: string) => request(kv.get(key)),
      put: (value: unknown, key: string) => request(void kv.set(key, value)),
      delete: (key: string) => request(void kv.delete(key)),
    },
  };
  const transaction = () => {
    const tx: { objectStore: (n: 'events' | 'kv') => unknown; oncomplete?: () => void } = {
      objectStore: (n) => stores[n],
    };
    setTimeout(() => tx.oncomplete?.(), 5); // after the answers of its requests
    return tx;
  };
  return {
    open: () => {
      const r: { result: unknown; onsuccess?: () => void } = {
        result: { transaction, close: () => undefined },
      };
      setTimeout(() => r.onsuccess?.());
      return r;
    },
  };
}

/** The person signed in on the phone, at their building. */
const ME = 'me:building';
const OTHER = 'other:building';
const entry = (n: number, kind: QueuedEvent['kind'] = 'event'): QueuedEvent => ({
  clientEventId: `id-${n}`,
  gateId: 'g',
  direction: 'IN',
  plate: `MH12AB${1000 + n}`,
  occurredAt: new Date(1_790_000_000_000 + n * 1000).toISOString(),
  kind,
});
const json = (status: number, body: unknown) => Response.json(body, { status });
const sentIds = (init: { body?: unknown }): string[] =>
  (JSON.parse(init.body as string) as { events: { clientEventId: string }[] }).events.map(
    (e) => e.clientEventId,
  );
/** The server when all is well: every event in the batch is accepted. */
const accept = (_url: string, init: { body?: unknown }) =>
  json(200, {
    results: init.body?.toString().includes('"events"')
      ? sentIds(init).map(() => ({ status: 'accepted' }))
      : undefined,
  });

const fetchMock = vi.fn<(url: string, init: { body?: unknown }) => Promise<Response> | Response>();
const send: Send = async (path, call) => fetchMock(path, call);
beforeEach(() => {
  vi.stubGlobal('indexedDB', memoryDb());
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe('entries saved on the phone while offline', () => {
  const temporary: [string, () => Response][] = [
    ['408 request timeout', () => json(408, { error: { code: 'timeout' } })],
    ['425 too early', () => json(425, {})],
    ['429 from our own limiter', () => json(429, { error: { code: 'rate_limited' } })],
    ['429 from a proxy', () => new Response('Too many requests', { status: 429 })],
    ['a 404 page from a proxy', () => new Response('<html>', { status: 404 })],
    ['a 400 that is not our JSON', () => json(400, { message: 'Bad request' })],
    ['a 403 from a firewall', () => new Response('<html>', { status: 403 })],
    ['a Wi-Fi sign-in page', () => new Response('<html>', { status: 200 })],
    ['a 502', () => new Response('', { status: 502 })],
  ];
  it.each(temporary)('are kept on %s, and sent on the next try', async (_name, answer) => {
    for (let n = 0; n < 3; n++) await enqueue(entry(n));
    await enqueue(entry(3, 'refusal'));

    fetchMock.mockImplementation(answer);
    const first = await flush(send, ME);
    expect(first).toEqual({ sent: 0, failed: true, signedOut: false, rejected: [] });
    expect(await pending()).toHaveLength(4);

    fetchMock.mockImplementation(accept);
    const second = await flush(send, ME);
    expect(second).toEqual({ sent: 4, failed: false, signedOut: false, rejected: [] });
    expect(await pending()).toHaveLength(0);
  });

  it('carry the photo they were read from, entries and turn-aways alike', async () => {
    await enqueue({ ...entry(0), plateReadId: 'photo-0' });
    await enqueue({ ...entry(1, 'refusal'), plateReadId: 'photo-1' });
    await enqueue(entry(2, 'refusal'));
    fetchMock.mockImplementation(accept);
    await flush(send, ME);
    const sent = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body as string));
    expect(sent[0].events[0].plateReadId).toBe('photo-0');
    expect(sent[1].plateReadId).toBe('photo-1');
    expect(sent[2]).not.toHaveProperty('plateReadId');
  });

  it('keep a turn-away on a temporary refusal too', async () => {
    await enqueue(entry(0, 'refusal'));
    fetchMock.mockImplementation(() => new Response('', { status: 429 }));
    expect(await flush(send, ME)).toMatchObject({ sent: 0, failed: true, rejected: [] });
    expect(await pending()).toHaveLength(1);
  });

  it('are kept when the answer has no result for them', async () => {
    for (let n = 0; n < 3; n++) await enqueue(entry(n));
    fetchMock.mockImplementation(() => json(200, { results: [{ status: 'accepted' }] }));
    expect(await flush(send, ME)).toMatchObject({ sent: 1, failed: true, rejected: [] });
    expect((await pending()).map((e) => e.clientEventId)).toEqual(['id-1', 'id-2']);
  });

  it('are kept when the session has ended', async () => {
    await enqueue(entry(0));
    fetchMock.mockImplementation(() => json(401, { error: { code: 'unauthenticated' } }));
    expect(await flush(send, ME)).toMatchObject({
      signedOut: true,
      why: 'unauthenticated',
      failed: false,
    });
    expect(await pending()).toHaveLength(1);
  });

  it('are sent however old they look, and the server says which are too old', async () => {
    await enqueue({ ...entry(0), occurredAt: new Date(Date.now() - 96 * 3600_000).toISOString() });
    fetchMock.mockImplementation(() => json(200, { results: [{ status: 'rejected_old' }] }));
    expect(await flush(send, ME)).toMatchObject({
      rejected: [{ plate: entry(0).plate, status: 'rejected_old' }],
    });
    expect(sentIds(fetchMock.mock.calls[0]![1])).toEqual(['id-0']);
    expect(await pending()).toHaveLength(0);
  });

  it('are removed and reported when our server refuses them', async () => {
    await enqueue(entry(0));
    await enqueue(entry(1, 'refusal'));
    fetchMock.mockImplementation(() => json(400, { error: { code: 'plate_too_short' } }));
    expect(await flush(send, ME)).toMatchObject({
      sent: 0,
      failed: false,
      rejected: [
        { plate: 'MH12AB1000', status: 'invalid' },
        { plate: 'MH12AB1001', status: 'invalid' },
      ],
    });
    expect(await pending()).toHaveLength(0);
  });

  it('are not lost because one of them makes the server refuse the whole batch', async () => {
    for (let n = 0; n < 5; n++) await enqueue(entry(n));
    fetchMock.mockImplementation((url, init) =>
      sentIds(init).includes('id-2')
        ? json(400, { error: { code: 'invalid' } })
        : accept(url, init),
    );
    expect(await flush(send, ME)).toEqual({
      sent: 4,
      failed: false,
      signedOut: false,
      rejected: [{ plate: 'MH12AB1002', status: 'invalid' }],
    });
    expect(await pending()).toHaveLength(0);
  });
});

describe('two syncs at once', () => {
  const slowly = async (url: string, init: { body?: unknown }) => {
    await new Promise((ok) => setTimeout(ok, 30));
    return accept(url, init);
  };

  it('send each entry once, also where the browser has no locks', async () => {
    vi.stubGlobal('navigator', {});
    for (let n = 0; n < 2; n++) await enqueue(entry(n));
    fetchMock.mockImplementation(slowly);
    const [a, b] = await Promise.all([flush(send, ME), flush(send, ME)]);
    expect(a.sent + b.sent).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('take turns across tabs with a lock of the browser', async () => {
    const names: string[] = [];
    let last: Promise<unknown> = Promise.resolve();
    vi.stubGlobal('navigator', {
      locks: {
        request: (name: string, work: () => Promise<unknown>) => {
          names.push(name);
          const next = last.then(work);
          last = next;
          return next;
        },
      },
    });
    await enqueue(entry(0));
    fetchMock.mockImplementation(slowly);
    await Promise.all([flush(send, ME), flush(send, ME)]);
    expect(names).toEqual(['gatebay-sync', 'gatebay-sync']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('a tab left open from an earlier sign-in', () => {
  it('keeps its entries and does not take the session for ended', async () => {
    await enqueue(entry(0));
    fetchMock.mockImplementation(() => json(403, { error: { code: 'csrf' } }));
    expect(await flush(send, ME)).toMatchObject({ stale: true, signedOut: false, sent: 0 });
    expect(await pending()).toHaveLength(1);
  });
});

describe('a phone that two people use', () => {
  it('keeps the entries of one, and does not send them as the other', async () => {
    await claim(OTHER);
    await enqueue({ ...entry(0), owner: OTHER });
    await enqueue({ ...entry(1, 'refusal'), owner: OTHER });

    await claim(ME);
    await enqueue({ ...entry(2), owner: ME });
    expect(await waiting(ME)).toMatchObject({ others: 2, mine: [{ clientEventId: 'id-2' }] });
    fetchMock.mockImplementation(accept);
    expect(await flush(send, ME)).toMatchObject({ sent: 1 });
    expect(sentIds(fetchMock.mock.calls[0]![1])).toEqual(['id-2']);
    expect((await pending()).map((e) => e.clientEventId)).toEqual(['id-0', 'id-1']);

    // The first one is back.
    await claim(OTHER);
    expect(await flush(send, OTHER)).toMatchObject({ sent: 2 });
    expect(await pending()).toHaveLength(0);
  });

  it('gives an entry saved without a name to the person the phone was marked for', async () => {
    await claim(OTHER);
    await enqueue(entry(0));
    await claim(ME);
    expect(await waiting(ME)).toMatchObject({ others: 1, mine: [] });
    expect(await waiting(OTHER)).toMatchObject({ others: 0 });
  });

  it('hands over only the entries of the person whose session it was', async () => {
    await enqueue({ ...entry(0), owner: OTHER });
    await enqueue({ ...entry(1), owner: ME });
    fetchMock.mockImplementation(() => json(200, { ok: true }));
    expect(await handOver(send, ME)).toEqual({ handed: 1, left: 0 });
    expect(sentIds(fetchMock.mock.calls[0]![1])).toEqual(['id-1']);
    expect(await pending()).toHaveLength(1);
  });
});

describe('entries still on a phone whose device was revoked (known issue 21)', () => {
  it('go to the manager, turn-aways too, and leave the phone when the server has them', async () => {
    for (let n = 0; n < 3; n++) await enqueue(entry(n, n === 1 ? 'refusal' : 'event'));
    fetchMock.mockImplementation(() => json(401, { error: { code: 'device_revoked' } }));
    expect(await flush(send, ME)).toMatchObject({ signedOut: true, why: 'device_revoked' });
    expect(await pending()).toHaveLength(3);

    fetchMock.mockReset();
    fetchMock.mockImplementation(() => json(200, { ok: true }));
    expect(await handOver(send, ME)).toEqual({ handed: 3, left: 0 });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/gate/revoked']);
    expect(await pending()).toHaveLength(0);
  });

  it.each([
    ['no connection', () => Promise.reject(new TypeError('offline'))],
    ['a busy server', () => json(503, {})],
    ['a Wi-Fi sign-in page', () => new Response('<html>', { status: 200 })],
    ['a lost key', () => json(401, { error: { code: 'proof_invalid' } })],
  ])('stay on the phone after %s, and are asked about only once', async (_name, reply) => {
    for (let n = 0; n < 3; n++) await enqueue(entry(n));
    fetchMock.mockImplementation(reply);
    expect(await handOver(send, ME)).toEqual({ handed: 0, left: 3 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await pending()).toHaveLength(3);
  });

  /** As gate_quarantine does it: keeps the oldest it has room for, knows a repeat, and says when some were left out. */
  const deviceWithRoom = (room: number) => {
    const stored = new Set<string>();
    fetchMock.mockImplementation((_url, init) => {
      const { events } = JSON.parse(init.body as string) as { events: QueuedEvent[] };
      const fresh = events
        .filter((e) => !stored.has(e.clientEventId))
        .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
      for (const e of fresh.slice(0, room - stored.size)) stored.add(e.clientEventId);
      return fresh.some((e) => !stored.has(e.clientEventId))
        ? json(409, { error: { code: 'revoked_full' } })
        : json(200, { ok: true });
    });
    return stored;
  };

  it.each([
    [8, 5],
    [250, 130],
    [3, 0],
  ])('counts what the server took of %i when it has room for %i', async (n, room) => {
    for (let i = 0; i < n; i++) await enqueue(entry(i));
    const stored = deviceWithRoom(room);
    expect(await handOver(send, ME)).toEqual({ handed: room, left: n - room });
    expect((await pending()).map((e) => e.clientEventId).filter((id) => stored.has(id))).toEqual(
      [],
    );
    expect(await pending()).toHaveLength(n - room);
    expect(fetchMock.mock.calls.length).toBeLessThan(20);
  });

  it('counts right when the clock was set back between two entries', async () => {
    await enqueue(entry(5));
    await enqueue(entry(1)); // made later, but it carries the older time
    const stored = deviceWithRoom(1);
    expect(await handOver(send, ME)).toEqual({ handed: 1, left: 1 });
    expect([...stored]).toEqual(['id-1']);
    expect((await pending()).map((e) => e.clientEventId)).toEqual(['id-5']);
  });

  it('are not held back by one the server refuses', async () => {
    for (let n = 0; n < 3; n++) await enqueue(entry(n));
    fetchMock.mockImplementation((_url, init) =>
      sentIds(init).includes('id-1')
        ? json(400, { error: { code: 'invalid_event' } })
        : json(200, { ok: true }),
    );
    expect(await handOver(send, ME)).toEqual({ handed: 2, left: 1 });
    expect((await pending()).map((e) => e.clientEventId)).toEqual(['id-1']);
  });
});
