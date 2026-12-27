import { afterEach, describe, expect, it, vi } from 'vitest';
import { answer, whenSessionLost } from '../src/app/gate/api';
import { makeSend } from '../src/app/gate/send';

afterEach(() => {
  whenSessionLost(null);
  vi.unstubAllGlobals();
});

const json = (status: number, body: unknown) => Response.json(body, { status });
const html = (status: number) =>
  new Response('<h1>Welcome</h1>', { status, headers: { 'content-type': 'text/html' } });
const failure = (res: Response) =>
  answer(res).then(
    () => null,
    (e: Error & { api?: boolean; status?: number }) => ({ code: e.message, api: e.api === true }),
  );

describe('what counts as an answer from our server', () => {
  it.each([
    ['a server error', json(500, { error: { code: 'internal' } })],
    ['a busy proxy', html(502)],
    ['a Wi-Fi sign-in page', html(200)],
    ['a page from a firewall', html(403)],
    ['an error that is not our JSON', json(404, { message: 'no' })],
    ['a request timeout', json(408, { error: { code: 'timeout' } })],
    ['too early', json(425, { error: { code: 'early' } })],
    ['an empty answer', new Response('', { status: 200 })],
  ])('%s counts as no network', async (_name, res) => {
    expect(await failure(res)).toEqual({ code: 'network', api: false });
  });

  it('our own refusal is a refusal, with its code', async () => {
    expect(await failure(json(409, { error: { code: 'revoked_full' } }))).toEqual({
      code: 'revoked_full',
      api: true,
    });
    expect(await answer(json(200, { inside: [] }))).toEqual({ inside: [] });
  });

  it('ends the session only on our own 401', async () => {
    const lost = vi.fn();
    whenSessionLost(lost);
    await failure(html(401));
    await failure(json(503, { error: { code: 'unauthenticated' } }));
    expect(lost).not.toHaveBeenCalled();
    await failure(json(401, { error: { code: 'unauthenticated' } }));
    expect(lost).toHaveBeenCalledWith('unauthenticated');
  });
});

describe('a call of the guard screen', () => {
  it('has a time limit, so a weak signal cannot hang the screen', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    const send = makeSend({
      csrf: 'c',
      signed: false,
      register: true,
      key: () => Promise.reject(new Error('unused')),
    });
    await send('/api/gate/inside', { method: 'GET' });
    await send('/api/gate/lookup', { method: 'POST', body: '{}' });
    await send('/api/gate/batch', { method: 'POST', body: '{}' });
    for (const [, init] of fetchMock.mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('signing out on a gate phone', () => {
  it('goes out unsigned, so a browser that lost its key can still be signed out', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      json(401, { error: { code: 'proof_invalid' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const send = makeSend({
      csrf: 'c',
      signed: true,
      register: true,
      key: () => Promise.reject(new Error('the key is gone')),
    });
    await send('/api/gate/signout', { method: 'POST', body: '{}' });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/gate/signout']);
    expect(fetchMock.mock.calls[0]![1]!.headers).not.toHaveProperty('x-proof');
  });
});
