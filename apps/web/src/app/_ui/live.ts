/** How often a live page asks for fresh data. */
export const LIVE_MS = 10_000;

/**
 * How long a page keeps updating after the person last touched it. Every request renews the session, so without this
 * limit an open page would keep an unattended manager signed in for ever and the 30-minute idle sign-out would be gone.
 */
export const LIVE_IDLE_MS = 5 * 60_000;

/** A form that never got an answer stops holding the page back after this long. */
export const LIVE_SEND_MS = 30_000;

export interface LiveState {
  now: number;
  visible: boolean;
  /** When the person last clicked, typed, scrolled or touched. */
  touchedAt: number;
  /** A form field has the cursor: new data must not move the page under it. */
  typing: boolean;
  /** When a form was sent that has not been answered yet. */
  sentAt: number | null;
  /** The last refresh is still on its way. */
  loading: boolean;
}

export const isIdle = (s: Pick<LiveState, 'now' | 'touchedAt'>): boolean =>
  s.now - s.touchedAt >= LIVE_IDLE_MS;

export function shouldRefresh(s: LiveState): boolean {
  if (!s.visible || s.typing || s.loading || isIdle(s)) return false;
  return s.sentAt === null || s.now - s.sentAt >= LIVE_SEND_MS;
}
