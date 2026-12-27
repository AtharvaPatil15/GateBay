'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { looksLikeIndianPlate, normalisePlate } from '@gatebay/shared/plate';
import { InsideList } from './InsideList';
import { PassForm } from './PassForm';
import { RequestCard } from './RequestCard';
import { ResultCard } from './ResultCard';
import { RevokedPhone } from './RevokedPhone';
import { showPlate } from '../_ui/format';
import { answer, call, isRefusal, shrink, whenSessionLost, whenStale, type PhotoRead } from './api';
import { LANGS, LANG_NAME, isLang, type Lang } from './i18n';
import * as store from './offline';
import type { PassEntry } from './qr';
import { makeSend } from './send';
import {
  OPEN,
  errKey,
  say,
  type Act,
  type Gate,
  type Inside,
  type Msg,
  type Req,
  type Shown,
} from './types';
import { useRequests } from './useRequests';
import { offlineLook, type Lookup } from './view';

const LAST_SYNC_MS = 60_000;
const plateKey = (p: string) => p.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function GateApp(props: {
  csrf: string;
  /** This is a gate phone, so every call is signed with this browser's key (known issue 17). */
  signed: boolean;
  owner: string;
  building: string;
  /** The building's time zone: every time on this screen is shown in it, not in the phone's. */
  timeZone: string;
  name: string;
  gates: Gate[];
  companies: { id: string; name: string }[];
  /** The counter as the server saw it when it made the page, so the first screen is already right. */
  start: { inside: number; bays: number };
  /** Demo only: the synthetic photos offered in place of a camera. */
  samples?: { file: string; known: boolean }[];
}) {
  const { csrf, signed, gates, companies, owner } = props;
  const send = useMemo(
    () => makeSend({ csrf, signed, register: true, key: store.proofKey }),
    [csrf, signed],
  );
  const [lang, setLang] = useState<Lang>('en');
  const [gateId, setGateId] = useState(gates[0]?.id ?? '');
  const [plate, setPlate] = useState('');
  const typed = plate.replace(/[^A-Z0-9]/gi, '').toUpperCase();
  const [plateLeft, setPlateLeft] = useState(false);
  // Only warn when the plate looks finished: the field was left, or it is long enough that no
  // Indian plate can still be mid-typing. Otherwise a correct plate would flash the hint on the way.
  const plateOdd =
    typed.length >= 6 && !looksLikeIndianPlate(typed) && (plateLeft || typed.length >= 11);
  const [shown, setShown] = useState<Shown | null>(null);
  const [inside, setInside] = useState<Inside[]>([]);
  const [count, setCount] = useState(props.start);
  const [online, setOnline] = useState(true);
  const [queued, setQueued] = useState(0);
  /** Unsent entries of other people on this phone. */
  const [others, setOthers] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);
  const acting = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [photoId, setPhotoId] = useState<string | null>(null);
  // Photos of checked plates, by plate, until the car goes in, out or away: a company may take a while to answer.
  const photos = useRef(new Map<string, string>());
  const [samplesOpen, setSamplesOpen] = useState(false);
  const [reqs, setReqs, refreshRequest] = useRequests(send, setOnline);
  const [askCompany, setAskCompany] = useState('');
  const [purpose, setPurpose] = useState('');
  const [passCode, setPassCode] = useState('');
  /** The token of a scanned pass that waits for the plate. */
  const [passToken, setPassToken] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [revoked, setRevoked] = useState(false);
  /** Someone signed in again in this browser since the page was loaded: nothing from it is taken any more. */
  const [stale, setStale] = useState(false);
  const cache = useRef<Map<string, string> | null>(null);
  const L = say(lang);
  const demo = (props.samples?.length ?? 0) > 0;
  // The answer sits above the form. After an action it is scrolled into view, clear of the keyboard.
  const answerRef = useRef<HTMLDivElement>(null);
  const [answered, setAnswered] = useState(0);
  const reveal = () => setAnswered((n) => n + 1);
  useEffect(() => {
    if (answered > 0) answerRef.current?.scrollIntoView({ block: 'start' });
  }, [answered]);
  const unfocus = () => (document.activeElement as HTMLElement | null)?.blur();

  const refreshQueue = useCallback(async () => {
    const w = await store.waiting(owner);
    setQueued(w.mine.length);
    setOthers(w.others);
  }, [owner]);

  /** Whether a vehicle is inside once the events still waiting on this phone are counted (known issue 25). */
  async function insideWithQueue(norm: string): Promise<boolean> {
    let now = inside.some((v) => v.plate === norm);
    for (const e of (await store.waiting(owner)).mine)
      if (e.kind === 'event' && plateKey(e.plate) === norm) now = e.direction === 'IN';
    return now;
  }

  /** The server no longer accepts this session: the saved plate list and saved request go now (PRD FR-13). Unsent events stay. */
  const dropSavedData = useCallback(
    async (why?: string) => {
      await store.wipeCache();
      cache.current = null;
      localStorage.removeItem('gb-req');
      setReqs([]);
      setInside([]);
      if (why === 'device_revoked') setRevoked(true);
      setMsg({ key: why === 'key_lost' ? 'err_key_lost' : 'err_unauthenticated', kind: 'err' });
    },
    [setReqs],
  );

  /** A call failed: our server's refusal is put into words, and anything else means there is no connection. */
  const failed = useCallback((err: unknown) => {
    if (isRefusal(err)) {
      const code = (err as Error).message;
      // A stale page has its own notice.
      if (code !== 'csrf') setMsg({ key: errKey(code), kind: 'err' });
      return;
    }
    setOnline(false);
    setMsg({ key: 'noConnection', kind: 'err' });
  }, []);

  useEffect(() => {
    setStale(false); // a new token means the server has just made this page anew
    whenSessionLost((why) => void dropSavedData(why));
    whenStale(() => setStale(true));
    return () => {
      whenSessionLost(null);
      whenStale(null);
    };
  }, [csrf, dropSavedData]);

  const refreshInside = useCallback(async () => {
    try {
      const [i, b] = await Promise.all([
        call<{ inside: Inside[] }>(send, '/api/gate/inside'),
        call<{ inside: number; totalBays: number }>(send, '/api/gate/board'),
      ]);
      setInside(i.inside);
      setCount({ inside: b.inside, bays: b.totalBays });
      setOnline(true);
    } catch (e) {
      // A refusal is the server answering: a 401 was already handled in call().
      if (!isRefusal(e)) setOnline(false);
    }
  }, [send]);

  const sync = useCallback(async () => {
    const r = await store.flush(send, owner);
    await refreshQueue();
    if (r.stale) return setStale(true);
    if (r.signedOut) {
      // Signed out elsewhere, expired, or the device was revoked. Unsent events stay for the same person's next sign-in.
      await dropSavedData(r.why);
      return;
    }
    const lost = r.rejected.length;
    if (lost > 0) {
      const plates = r.rejected.map((x) => x.plate).join(', ');
      setMsg({ key: 'lostEvents', vars: { n: lost, plates }, kind: 'err' });
    } else if (!r.failed && r.sent > 0) setMsg({ key: 'synced', kind: 'ok' });
    // Only the server's own answer takes the "no connection" notice down, never the phone thinking it is back.
    if (r.failed) setOnline(false);
    else await refreshInside();
  }, [send, owner, refreshInside, refreshQueue, dropSavedData]);

  // The language and gate remembered on this phone.
  useEffect(() => {
    const l = localStorage.getItem('gb-lang');
    if (isLang(l)) setLang(l);
    const g = localStorage.getItem('gb-gate');
    if (g && gates.some((x) => x.id === g)) setGateId(g);
  }, [gates]);

  // The service worker keeps this page for opening it offline. It is asked to, because after signing in the page was never
  // loaded by itself; and asked again when a first or a new worker takes over.
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const sw = navigator.serviceWorker;
    const keep = () => sw.controller?.postMessage('keep-gate');
    sw.addEventListener('controllerchange', keep);
    void sw.register('/sw.js');
    keep();
    return () => sw.removeEventListener('controllerchange', keep);
  }, []);

  // Startup: the saved plate list, then the first sync, repeated every minute and on reconnecting.
  useEffect(() => {
    void (async () => {
      await store.claim(owner);
      cache.current = await store.loadCache();
      await refreshQueue();
      await sync();
      try {
        const c = await call<{ plates: { plate: string; company: string }[] }>(
          send,
          '/api/gate/cache',
        );
        await store.saveCache(c.plates);
        cache.current = new Map(c.plates.map((p) => [p.plate, p.company]));
      } catch {
        /* keep the older saved list */
      }
    })();
    const iv = setInterval(() => void sync(), LAST_SYNC_MS);
    const up = () => void sync();
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    // A page that opens with no network never hears an 'offline' event, so it looks for itself.
    if (!navigator.onLine) down();
    return () => {
      clearInterval(iv);
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, [send, owner, refreshInside, refreshQueue, sync]);

  useEffect(() => {
    document.documentElement.lang = lang;
    localStorage.setItem('gb-lang', lang);
  }, [lang]);

  async function check(e: React.FormEvent) {
    e.preventDefault();
    unfocus();
    setMsg(null);
    setShown(null);
    setAskCompany('');
    const p = plate.trim();
    if (!p) {
      reveal();
      return setMsg({ key: 'err_plate_empty', kind: 'err' });
    }
    if (photoId) photos.current.set(plateKey(p), photoId);
    setBusy(true);
    try {
      const look = await call<Lookup>(send, '/api/gate/lookup', {
        plate: p,
        gateId,
        ...(photoId ? { plateReadId: photoId } : {}),
      });
      setOnline(true);
      // A company is being asked about this car already: its card is the answer, and a second request would not help.
      const open = reqs.some((r) => OPEN.includes(r.status) && r.plate === look.plate);
      if (open && look.outcome === 'ASK') return setMsg({ key: 'alreadyAsked', kind: 'info' });
      setShown({ look, offline: false });
    } catch (err) {
      if (isRefusal(err)) failed(err);
      else {
        // No network: the saved list is a hint, and the guard decides. The plate is checked by the same rules as on
        // the server, so a letter the server would refuse is never silently dropped here.
        setOnline(false);
        const n = normalisePlate(p);
        if (!n.ok) setMsg({ key: errKey(`plate_${n.reason}`), kind: 'err' });
        else
          setShown({
            offline: true,
            look: offlineLook(
              n.plate,
              cache.current?.get(n.plate) ?? null,
              await insideWithQueue(n.plate),
              { buildingInside: count.inside, totalBays: count.bays },
            ),
          });
      }
    } finally {
      setPhotoId(null);
      setBusy(false);
      reveal();
    }
  }

  /** A photo of the plate. The reader only suggests: the text lands in the plate box and the guard presses Check. */
  async function readPhoto(file: File | undefined, raw = false) {
    if (!file) return;
    setMsg(null);
    setShown(null);
    setPhotoId(null); // if this one fails, the last car's photo must not go with the next plate
    setBusy(true);
    try {
      let body: Blob;
      try {
        body = raw ? file : await shrink(file);
      } catch {
        throw new Error('image_unreadable');
      }
      const res = await send('/api/plates/read', { method: 'POST', type: 'image/jpeg', body });
      const r = await answer<PhotoRead>(res);
      const top = r.candidates[0];
      // Also when nothing was read: the photo is stored, and belongs to the plate the guard types.
      setPhotoId(r.plateReadId);
      if (r.status === 'ok' && top) {
        setPlate(top.text);
        setMsg({
          key: 'photoRead',
          vars: { pct: String(Math.round(top.confidence * 100)) },
          kind: 'ok',
        });
      } else setMsg({ key: r.status === 'none' ? 'photoNone' : 'photoDown', kind: 'info' });
    } catch (err) {
      const code = (err as Error).message;
      // The photo could not be opened on the phone: that says nothing about the connection.
      const local = code === 'image_unreadable';
      if (local) setMsg({ key: errKey(code), kind: 'err' });
      else if (isRefusal(err)) failed(err);
      else {
        setOnline(false);
        setMsg({ key: 'err_network', kind: 'err' });
      }
    } finally {
      if (fileInput.current) fileInput.current.value = '';
      setBusy(false);
      reveal();
    }
  }

  /** Records an entry, exit or turn-away. Without a network the event waits on the phone under the same id. */
  async function act(
    kind: 'IN' | 'OUT' | 'AWAY',
    plateText: string,
    extra: { requestId?: string; passId?: string } = {},
  ): ReturnType<Act> {
    if (acting.current) return null;
    acting.current = true;
    setBusy(true);
    setMsg(null);
    const id = crypto.randomUUID();
    let how: 'sent' | 'saved' = 'sent';
    const at = new Date().toISOString();
    const photo = photos.current.get(plateKey(plateText));
    const base = {
      clientEventId: id,
      gateId,
      plate: plateText,
      occurredAt: at,
      ...(photo ? { plateReadId: photo } : {}),
    };
    try {
      if (!navigator.onLine) throw new TypeError('offline');
      if (kind === 'AWAY') await call(send, '/api/gate/refusals', base);
      else {
        const r = await call<{ status: string; flagged: boolean }>(send, '/api/gate/events', {
          ...base,
          ...extra,
          direction: kind,
        });
        if (
          r.status !== 'accepted' &&
          r.status !== 'accepted_flagged' &&
          r.status !== 'duplicate'
        ) {
          setMsg({ key: errKey(r.status), kind: 'err' });
          reveal();
          acting.current = false;
          setBusy(false);
          return null;
        }
      }
      setMsg({
        key: kind === 'IN' ? 'recordedIn' : kind === 'OUT' ? 'recordedOut' : 'recordedAway',
        vars: { plate: showPlate(plateKey(plateText)) },
        kind: 'ok',
      });
      setOnline(true);
      void refreshInside();
    } catch (err) {
      if (isRefusal(err)) {
        failed(err);
        reveal();
        acting.current = false;
        setBusy(false);
        return null;
      }
      // A second tap on the same direction would queue a duplicate that the server records as a sync issue.
      const norm = plateKey(plateText);
      // Only a true duplicate is skipped: the newest event already waiting on this phone for the plate goes the same way.
      // The cached inside list is never used to drop an event, because it can be out of date.
      const newest = (await store.waiting(owner)).mine
        .filter((e) => e.kind === 'event' && plateKey(e.plate) === norm)
        .at(-1);
      const already = kind !== 'AWAY' && newest?.direction === kind;
      if (!already)
        await store.enqueue({
          owner,
          ...base,
          ...extra,
          direction: kind === 'OUT' ? 'OUT' : 'IN',
          kind: kind === 'AWAY' ? 'refusal' : 'event',
        });
      await refreshQueue();
      setOnline(false);
      setMsg({ key: 'offlineSaved', kind: 'info' });
      how = 'saved';
    }
    photos.current.delete(plateKey(plateText));
    setShown(null);
    // This car is dealt with, wherever the button was pressed. The cards of other cars stay.
    setReqs((cur) => cur.filter((r) => plateKey(r.plate) !== plateKey(plateText)));
    setPlate('');
    acting.current = false;
    setBusy(false);
    return how;
  }

  /** Asks the visited company. From here the guard waits for the answer, which arrives by polling. */
  async function askCompanyNow(look: Lookup) {
    if (!askCompany) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await call<{ id: string }>(send, '/api/requests', {
        plate: look.plate,
        companyId: askCompany,
        purpose,
      });
      const req: Req = {
        id: r.id,
        plate: look.plate,
        company: companies.find((c) => c.id === askCompany)?.name ?? '',
        status: 'PENDING',
      };
      setReqs((cur) => [...cur.filter((x) => x.plate !== req.plate), req]);
      setShown(null);
      setPurpose('');
    } catch (err) {
      failed(err);
    }
    setBusy(false);
  }

  async function cancelRequest(id: string) {
    setBusy(true);
    try {
      const r = await call<{ cancelled: boolean }>(send, `/api/requests/${id}/cancel`, {});
      if (r.cancelled)
        setReqs((cur) => cur.map((x) => (x.id === id ? { ...x, status: 'CANCELLED' } : x)));
      // Someone answered a moment earlier: show what really happened.
      else await refreshRequest(id);
    } catch (err) {
      failed(err);
    }
    setBusy(false);
  }

  /** A visitor pass: the scanned token or the six-digit code, and the confirmed plate. */
  async function checkPass(
    pass: PassEntry = passToken ? { token: passToken } : { code: passCode },
  ) {
    unfocus();
    setMsg(null);
    setShown(null);
    setAskCompany('');
    const p = plate.trim();
    if (!p) {
      reveal();
      return setMsg({ key: 'err_plate_empty', kind: 'err' });
    }
    if (photoId) photos.current.set(plateKey(p), photoId);
    setBusy(true);
    try {
      const r = await call<{ passId: string; look: Lookup }>(send, '/api/gate/pass-check', {
        ...pass,
        plate: p,
        gateId,
      });
      setShown({ look: r.look, offline: false, passId: r.passId });
      setPassCode('');
      setPassToken(null);
      setPhotoId(null);
    } catch (err) {
      const c = (err as Error).message;
      if (!isRefusal(err)) {
        setOnline(false);
        setMsg({ key: 'offlinePass', kind: 'err' });
      } else if (c === 'pass_not_found') {
        setPassToken(null);
        setMsg({ key: 'passNotFound', kind: 'err' });
      } else failed(err);
    }
    setBusy(false);
    reveal();
  }

  /**
   * Only a page loaded as /gate may use the camera (next.config.ts), and after signing in the guard is still on the
   * page that was loaded as /login. That one is loaded again first, with the typed plate kept.
   */
  function openScanner() {
    setMsg(null);
    const [loaded] = performance.getEntriesByType('navigation');
    if (loaded && new URL(loaded.name).pathname !== '/gate') {
      sessionStorage.setItem('gb-scan', plate);
      location.reload();
    } else setScanning(true);
  }
  useEffect(() => {
    const kept = sessionStorage.getItem('gb-scan');
    if (kept === null) return;
    sessionStorage.removeItem('gb-scan');
    setPlate(kept);
    setScanning(true);
  }, []);

  function passFound(pass: PassEntry) {
    setScanning(false);
    if ('token' in pass) {
      setPassToken(pass.token);
      setPassCode('');
    } else setPassCode(pass.code);
    if (plate.trim()) void checkPass(pass);
    else {
      setMsg({ key: 'scanNeedPlate', kind: 'info' });
      reveal();
    }
  }

  /** Why sign-out waits: entries that are not sent, or no answer from the server. `n` is the number of entries. */
  const [leaving, setLeaving] = useState<{ why: 'unsent' | 'offline'; n: number } | null>(null);

  /**
   * Waiting entries get one more try first. The phone is wiped only once the server has confirmed the sign-out: without
   * a connection the guard stays signed in, with the saved list still there to work with.
   */
  async function signOut(anyway = false) {
    setBusy(true);
    setMsg(null);
    await sync();
    const n = (await store.waiting(owner)).mine.length;
    if (n > 0 && !anyway && navigator.onLine) {
      setLeaving({ why: 'unsent', n });
      return setBusy(false);
    }
    try {
      await call(send, '/api/gate/signout', {});
    } catch (e) {
      const { status, message } = e as { status?: number; message: string };
      // "You are not signed in" confirms it as well. A revoked phone shows its own screen instead.
      if (status !== 401 || message === 'device_revoked') {
        if (isRefusal(e)) failed(e);
        else {
          setOnline(false);
          setLeaving({ why: 'offline', n });
        }
        return setBusy(false);
      }
    }
    // Nothing readable stays on the phone after sign-out.
    await store.wipeCache();
    localStorage.removeItem('gb-req');
    if ('caches' in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
    location.assign('/login');
  }

  /** The same from a result or request card: the confirmation is brought into view. */
  const actOnCard: Act = async (...args) => {
    const how = await act(...args);
    reveal();
    return how;
  };

  if (revoked) return <RevokedPhone csrf={csrf} owner={owner} />;

  return (
    <div className="gapp">
      <header className="ghead">
        <div className="gtitle">
          <b>{props.building || 'GateBay'}</b>
          <span>{props.name}</span>
        </div>
        <div className="gtools">
          <select
            aria-label={L('language')}
            value={lang}
            onChange={(e) => setLang(e.target.value as Lang)}
          >
            {LANGS.map((l) => (
              <option key={l} value={l}>
                {LANG_NAME[l]}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn quiet"
            disabled={busy}
            onClick={() => void signOut()}
          >
            {L('signOut')}
          </button>
        </div>
      </header>

      {stale ? (
        <div className="gbanner gstale" role="alert">
          {L('stale')}
          <button type="button" className="btn primary big wide" onClick={() => location.reload()}>
            {L('reload')}
          </button>
        </div>
      ) : null}
      {!online ? (
        <div className="gbanner" role="status">
          {L('offlineBanner')}
        </div>
      ) : null}
      {queued > 0 ? (
        <div className="gbanner warn" role="status">
          {L('notSynced', { n: queued })}
        </div>
      ) : null}
      {others > 0 ? (
        <div className="gbanner" role="status">
          {L('othersWaiting', { n: others })}
        </div>
      ) : null}

      {leaving ? (
        <section className="gresult ask gleave" aria-live="assertive">
          <div className="gh">{L('signOut')}</div>
          {leaving.why === 'offline' ? <p className="gwhy">{L('leaveOffline')}</p> : null}
          {leaving.n > 0 ? <p className="gwhy">{L('leaveUnsent', { n: leaving.n })}</p> : null}
          <div className="grow">
            <button
              type="button"
              className="btn big"
              disabled={busy}
              onClick={() => void signOut(leaving.why === 'unsent')}
            >
              {L(leaving.why === 'unsent' ? 'signOutAnyway' : 'tryAgain')}
            </button>
            <button type="button" className="btn primary big" onClick={() => setLeaving(null)}>
              {L('staySignedIn')}
            </button>
          </div>
        </section>
      ) : null}

      <div className="gout" ref={answerRef}>
        {msg ? (
          <p className={`gmsg ${msg.kind}`} role={msg.kind === 'err' ? 'alert' : 'status'}>
            {L(msg.key, msg.vars)}
          </p>
        ) : null}

        {shown ? (
          <ResultCard
            shown={shown}
            lang={lang}
            timeZone={props.timeZone}
            busy={busy}
            companies={companies}
            demo={demo}
            askCompany={askCompany}
            setAskCompany={setAskCompany}
            purpose={purpose}
            setPurpose={setPurpose}
            act={actOnCard}
            ask={(look) => void askCompanyNow(look)}
            done={() => {
              setShown(null);
              setPlate('');
            }}
          />
        ) : null}

        {reqs
          // A car just checked is answered by its result, which is newer than the card.
          .filter((r) => !shown || plateKey(r.plate) !== plateKey(shown.look.plate))
          .map((r) => (
            <RequestCard
              key={r.id}
              req={r}
              lang={lang}
              busy={busy}
              act={actOnCard}
              cancel={() => void cancelRequest(r.id)}
              close={() => setReqs((cur) => cur.filter((x) => x.id !== r.id))}
            />
          ))}
      </div>

      <form className="gform" onSubmit={check}>
        <label className="glabel" htmlFor="gate-pick">
          {L('gate')}
        </label>
        <select
          id="gate-pick"
          value={gateId}
          onChange={(e) => {
            setGateId(e.target.value);
            localStorage.setItem('gb-gate', e.target.value);
          }}
        >
          {gates.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        <label className="glabel" htmlFor="gate-plate">
          {L('plate')}
        </label>
        <input
          id="gate-plate"
          className="gplate mono"
          inputMode="text"
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={20}
          placeholder={L('platePlaceholder')}
          value={plate}
          onChange={(e) => {
            setPlate(e.target.value.toUpperCase());
            setPlateLeft(false);
          }}
          onFocus={() => setPlateLeft(false)}
          onBlur={() => setPlateLeft(true)}
          aria-describedby="gate-plate-hint"
        />
        <div className="grow">
          <button type="submit" className="btn primary big" disabled={busy || !gateId}>
            {busy ? L('loading') : L('check')}
          </button>
          <button
            type="button"
            className="btn big"
            onClick={() => {
              setPlate('');
              setShown(null);
              setMsg(null);
              setPhotoId(null);
            }}
          >
            {L('clear')}
          </button>
        </div>
        {/* Below the buttons: it appears as the field is left, and must not move Check away from a finger on its way. */}
        <p id="gate-plate-hint" className={plateOdd ? 'ghint' : 'ghint empty'} role="status">
          {plateOdd ? L('plateOdd') : ''}
        </p>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          aria-label={L('photo')}
          onChange={(e) => void readPhoto(e.target.files?.[0])}
        />
        <button
          type="button"
          className="btn big wide"
          disabled={busy || !online}
          onClick={() =>
            props.samples && props.samples.length > 0
              ? setSamplesOpen((o) => !o)
              : fileInput.current?.click()
          }
        >
          {L('photo')}
        </button>
        {props.samples && props.samples.length > 0 ? (
          <details
            className="samples"
            open={samplesOpen}
            onToggle={(e) => setSamplesOpen(e.currentTarget.open)}
          >
            <summary>
              Demo: choose one of 12 sample photos (your own photos are not read in the demo)
            </summary>
            <div className="thumbs">
              {props.samples.map((x, i) => (
                <button
                  key={x.file}
                  type="button"
                  disabled={busy || !online}
                  aria-label={`Sample photo ${i + 1}`}
                  onClick={async () => {
                    setSamplesOpen(false);
                    const b = await (await fetch(`/demo-plates/${x.file}`)).blob();
                    void readPhoto(new File([b], x.file, { type: 'image/jpeg' }), true);
                  }}
                >
                  <img
                    src={`/demo-plates/${x.file}`}
                    alt=""
                    width={96}
                    height={48}
                    loading="lazy"
                  />
                  <span>{String(i + 1).padStart(2, '0')}</span>
                </button>
              ))}
            </div>
          </details>
        ) : null}
      </form>

      <PassForm
        lang={lang}
        busy={busy}
        online={online}
        code={passCode}
        setCode={(code) => {
          setPassCode(code);
          setPassToken(null);
        }}
        scanned={passToken !== null}
        check={() => void checkPass()}
        scanning={scanning}
        scan={openScanner}
        found={passFound}
        closeScan={(why) => {
          setScanning(false);
          if (why) {
            setMsg({ key: why, kind: 'err' });
            reveal();
          }
        }}
      />

      <InsideList
        lang={lang}
        timeZone={props.timeZone}
        busy={busy}
        inside={inside}
        count={count.inside}
        bays={count.bays}
        refresh={() => void refreshInside()}
        act={act}
      />
    </div>
  );
}
