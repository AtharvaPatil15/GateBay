import { describe, expect, it } from 'vitest';
import { LIVE_IDLE_MS, LIVE_MS, LIVE_SEND_MS, shouldRefresh } from '../src/app/_ui/live';

const now = 1_790_000_000_000;
const using = {
  now,
  visible: true,
  touchedAt: now - 1000,
  typing: false,
  sentAt: null,
  loading: false,
};

describe('a page that updates by itself', () => {
  it('updates while someone is using it', () => {
    expect(shouldRefresh(using)).toBe(true);
    expect(shouldRefresh({ ...using, touchedAt: now - LIVE_IDLE_MS + 1 })).toBe(true);
  });

  it('stops five minutes after the last touch, so it cannot keep an idle session alive', () => {
    expect(shouldRefresh({ ...using, touchedAt: now - LIVE_IDLE_MS })).toBe(false);
    // Left alone from here on, the last request of the page is well before the 30-minute sign-out.
    let last = 0;
    for (let t = 0; t <= 30 * 60_000; t += LIVE_MS)
      if (shouldRefresh({ ...using, now: now + t, touchedAt: now })) last = t;
    expect(last).toBeLessThan(LIVE_IDLE_MS);
  });

  it('waits while the tab is hidden, a field has the cursor or a refresh is on its way', () => {
    expect(shouldRefresh({ ...using, visible: false })).toBe(false);
    expect(shouldRefresh({ ...using, typing: true })).toBe(false);
    expect(shouldRefresh({ ...using, loading: true })).toBe(false);
  });

  it('waits for a form that was sent, but not for ever', () => {
    expect(shouldRefresh({ ...using, sentAt: now - 500 })).toBe(false);
    expect(shouldRefresh({ ...using, sentAt: now - LIVE_SEND_MS })).toBe(true);
  });
});
