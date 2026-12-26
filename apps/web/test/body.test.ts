import { describe, expect, it } from 'vitest';
import { readBody } from '../src/server/body';

/** A body that arrives in chunks and does not say how long it is. Counts what was asked for, to prove an early stop. */
function chunked(size: number, count: number) {
  const seen = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        if (seen.pulled >= count) return c.close();
        seen.pulled++;
        c.enqueue(new Uint8Array(size).fill(97));
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { req: { body, headers: new Headers() }, seen };
}

describe('reading a request body', () => {
  it('stops at the limit when the body hides its length', async () => {
    const { req, seen } = chunked(1000, 60_000);
    expect(await readBody(req, 5000)).toBeNull();
    expect(seen.pulled).toBe(6);
    expect(seen.cancelled).toBe(true);
  });

  it('accepts a body of exactly the limit, joined in order', async () => {
    const { req } = chunked(1000, 5);
    expect((await readBody(req, 5000))?.length).toBe(5000);
  });

  it('refuses an announced size over the limit without reading', async () => {
    const { req, seen } = chunked(1000, 10);
    req.headers.set('content-length', '10000');
    expect(await readBody(req, 5000)).toBeNull();
    expect(seen.pulled).toBe(0);
  });

  it('counts bytes, not characters, and keeps text whole across chunks', async () => {
    const bytes = new TextEncoder().encode('गेट');
    const req = () => ({
      headers: new Headers(),
      body: new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes.slice(0, 4));
          c.enqueue(bytes.slice(4));
          c.close();
        },
      }),
    });
    expect(bytes.length).toBe(9);
    expect(await readBody(req(), 8)).toBeNull();
    expect((await readBody(req(), 9))?.toString('utf8')).toBe('गेट');
  });

  it('treats a missing body as empty', async () => {
    expect((await readBody({ body: null, headers: new Headers() }, 10))?.length).toBe(0);
  });
});
