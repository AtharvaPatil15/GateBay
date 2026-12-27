import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/server/config';

const base = {
  DATABASE_URL_APP: 'postgresql://x:y@localhost:5433/z',
  APP_SECRET: 'a-secret-that-is-at-least-thirty-two-characters-long',
};

describe('configuration', () => {
  it('refuses a demo reserve that is not smaller than the global cap (known issue 49)', () => {
    expect(() =>
      loadConfig({ ...base, DEMO_MODE: 'true', DEMO_MAX_SANDBOXES: '20', DEMO_RESERVED: '20' }),
    ).toThrow(/DEMO_RESERVED must be smaller/);
    expect(() =>
      loadConfig({ ...base, DEMO_MODE: 'true', DEMO_MAX_SANDBOXES: '21', DEMO_RESERVED: '20' }),
    ).not.toThrow();
  });
  it('does not check the reserve when the demo is off', () => {
    expect(() =>
      loadConfig({ ...base, DEMO_MODE: 'false', DEMO_MAX_SANDBOXES: '5', DEMO_RESERVED: '20' }),
    ).not.toThrow();
  });
});

describe('production demo needs a proxy address (known issue 15)', () => {
  const prod = { ...base, NODE_ENV: 'production', DEMO_MODE: 'true' };
  it('refuses to start a public demo without a trusted proxy', () => {
    expect(() => loadConfig(prod)).toThrow(/TRUSTED_PROXY=true/);
    expect(() => loadConfig({ ...prod, TRUSTED_PROXY: 'false' })).toThrow(/TRUSTED_PROXY=true/);
  });
  it('starts with a trusted proxy, with or without a client-address header', () => {
    expect(() => loadConfig({ ...prod, TRUSTED_PROXY: 'true' })).not.toThrow();
    expect(() =>
      loadConfig({ ...prod, TRUSTED_PROXY: 'true', CLIENT_IP_HEADER: 'cf-connecting-ip' }),
    ).not.toThrow();
  });
  it('does not touch development or a non-demo production', () => {
    expect(() => loadConfig({ ...base, DEMO_MODE: 'true' })).not.toThrow();
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).not.toThrow();
  });
  it('rejects a header name that is not one', () => {
    expect(() => loadConfig({ ...base, CLIENT_IP_HEADER: 'x y;z' })).toThrow(/header name/);
  });
});

describe('optional values passed as empty strings', () => {
  it('treats them as unset, so a compose file may always pass them', () => {
    const c = loadConfig({ ...base, CLIENT_IP_HEADER: '', DEMO_CONTACT: '  ' });
    expect(c.CLIENT_IP_HEADER).toBeUndefined();
    expect(c.DEMO_CONTACT).toBeUndefined();
  });
  it('keeps a contact line, and refuses a very long one', () => {
    expect(loadConfig({ ...base, DEMO_CONTACT: 'Write to the owner' }).DEMO_CONTACT).toBe(
      'Write to the owner',
    );
    expect(() => loadConfig({ ...base, DEMO_CONTACT: 'x'.repeat(201) })).toThrow(/DEMO_CONTACT/);
  });
});

describe('secrets', () => {
  const long = (c: string) => c.repeat(32);
  it('takes older app secrets as a list, under the same length rule, and none by default', () => {
    expect(loadConfig(base).APP_SECRET_PREVIOUS).toEqual([]);
    expect(loadConfig({ ...base, APP_SECRET_PREVIOUS: '' }).APP_SECRET_PREVIOUS).toEqual([]);
    expect(
      loadConfig({ ...base, APP_SECRET_PREVIOUS: `${long('a')},${long('b')}` }).APP_SECRET_PREVIOUS,
    ).toEqual([long('a'), long('b')]);
    expect(() => loadConfig({ ...base, APP_SECRET_PREVIOUS: `${long('a')},tooshort` })).toThrow(
      /^(?!.*tooshort).*APP_SECRET_PREVIOUS/,
    );
  });
  it('takes a reader secret of 32 or more plain characters, or none', () => {
    expect(loadConfig({ ...base, READER_SECRET: '' }).READER_SECRET).toBeUndefined();
    expect(loadConfig({ ...base, READER_SECRET: long('r') }).READER_SECRET).toBe(long('r'));
    expect(() => loadConfig({ ...base, READER_SECRET: 'short' })).toThrow(/READER_SECRET/);
    expect(() => loadConfig({ ...base, READER_SECRET: `${long('r')} x` })).toThrow(/READER_SECRET/);
  });
});

describe('the source code link', () => {
  it('takes an https address, and blank means no link', () => {
    const url = 'https://github.com/example/gatebay';
    expect(loadConfig({ ...base, DEMO_REPO_URL: url }).DEMO_REPO_URL).toBe(url);
    expect(loadConfig({ ...base, DEMO_REPO_URL: '' }).DEMO_REPO_URL).toBeUndefined();
    expect(loadConfig(base).DEMO_REPO_URL).toBeUndefined();
  });
  it('refuses anything that is not https', () => {
    for (const bad of ['http://example.com', 'javascript:alert(1)', 'github.com/example'])
      expect(() => loadConfig({ ...base, DEMO_REPO_URL: bad }), bad).toThrow(/DEMO_REPO_URL/);
  });
});
