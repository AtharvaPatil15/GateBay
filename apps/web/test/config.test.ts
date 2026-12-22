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
