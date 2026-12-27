import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

/** The service worker, run with just enough around it to open /gate and to keep it. */
function worker(fetch: (input: unknown) => Promise<Response>, kept?: Response) {
  const listeners = new Map<string, (e: unknown) => void>();
  const put = vi.fn<(key: unknown, res: Response) => Promise<void>>(async () => undefined);
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self: {
      addEventListener: (name: string, fn: (e: unknown) => void) => listeners.set(name, fn),
    },
    caches: {
      match: async () => kept,
      open: async () => ({ put, keys: async () => [], match: async () => undefined }),
    },
    location: { origin: 'https://gate.test' },
    fetch,
    URL,
    Set,
    Promise,
    setTimeout,
  });
  const on = (name: string, event: object) => listeners.get(name)!(event);
  return {
    put,
    open: () => {
      let answer!: Promise<Response>;
      on('fetch', {
        request: { url: 'https://gate.test/gate', method: 'GET', mode: 'navigate' },
        respondWith: (r: Promise<Response>) => (answer = r),
      });
      return answer;
    },
    keep: async () => {
      let done!: Promise<unknown>;
      on('message', { data: 'keep-gate', waitUntil: (p: Promise<unknown>) => (done = p) });
      await done;
    },
  };
}

const page = (status: number, body: string) => new Response(body, { status });
const kept = () => page(200, 'the kept page');

describe('opening the guard page', () => {
  it.each([500, 502, 503, 504])(
    'shows the kept page when the server answers %i',
    async (status) => {
      const sw = worker(async () => page(status, 'Bad gateway'), kept());
      expect(await (await sw.open()).text()).toBe('the kept page');
    },
  );

  it('passes on every other answer of the server, and a failure when nothing is kept', async () => {
    const login = worker(async () => page(200, 'fresh'), kept());
    expect(await (await login.open()).text()).toBe('fresh');
    const bare = worker(async () => page(502, 'Bad gateway'));
    expect((await bare.open()).status).toBe(502);
  });

  it('does not keep a page that is not the guard page, such as a Wi-Fi sign-in page', async () => {
    const sw = worker(async () => page(200, '<h1>Welcome to the Wi-Fi</h1>'));
    await sw.keep();
    expect(sw.put).not.toHaveBeenCalled();
  });
});
