import { CATALOGS, t, type Key, type Lang } from './i18n';
import type { Lookup } from './view';

export interface Gate {
  id: string;
  name: string;
}
export interface Inside {
  plate: string;
  since: string;
  company: string | null;
}
export interface Shown {
  look: Lookup;
  offline: boolean;
  passId?: string;
}
export interface Req {
  id: string;
  plate: string;
  company: string;
  status:
    | 'PENDING'
    | 'ESCALATED'
    | 'APPROVED'
    | 'DECLINED'
    | 'EXPIRED'
    | 'CANCELLED'
    | 'REVOKED'
    /** Approved, but the time in which the vehicle may come in has passed. */
    | 'RAN_OUT';
}
export const OPEN = ['PENDING', 'ESCALATED'];

/** Kept as a key and its values, and put into words when shown, so it always reads in the language chosen now. */
export interface Msg {
  key: Key;
  vars?: Record<string, string | number>;
  /** 'info' is neither: something to read that did not succeed or fail. */
  kind: 'ok' | 'info' | 'err';
}

export const errKey = (code: string): Key => {
  const k = `err_${code}`;
  return k in CATALOGS.en ? (k as Key) : 'err_generic';
};

/** Puts a text key into the language chosen on this phone. */
export type Say = (k: Key, v?: Record<string, string | number>) => string;
export const say =
  (lang: Lang): Say =>
  (k, v) =>
    t(lang, k, v);

/**
 * Records an entry, exit or turn-away of one plate. Answers 'sent', 'saved' (waiting on this phone), or null when
 * nothing was recorded.
 */
export type Act = (
  kind: 'IN' | 'OUT' | 'AWAY',
  plate: string,
  extra?: { requestId?: string; passId?: string },
) => Promise<'sent' | 'saved' | null>;
