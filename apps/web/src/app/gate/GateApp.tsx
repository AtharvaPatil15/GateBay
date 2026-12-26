'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { looksLikeIndianPlate, normalisePlate } from '@gatebay/shared/plate';
import { CATALOGS, LANGS, LANG_NAME, isLang, t, type Key, type Lang } from './i18n';
import * as store from './offline';
import { clock, offlineLook, offlineNotes, resultHeadline, resultTone, type Lookup } from './view';

interface Gate {
  id: string;
  name: string;
}
interface Inside {
  plate: string;
  since: string;
  company: string | null;
}
interface Shown {
  look: Lookup;
  offline: boolean;
  passId?: string;
}
interface Req {
  id: string;
  plate: string;
  company: string;
  status: 'PENDING' | 'ESCALATED' | 'APPROVED' | 'DECLINED' | 'EXPIRED' | 'CANCELLED' | 'REVOKED';
}
const OPEN = ['PENDING', 'ESCALATED'];
const POLL_MS = 2000;

const LAST_SYNC_MS = 60_000;

/** Kept as a key and its values, and put into words when shown, so it always reads in the language chosen now. */
interface Msg {
  key: Key;
  vars?: Record<string, string | number>;
  kind: 'ok' | 'err';
}

const errKey = (code: string): Key => {
  const k = `err_${code}`;
  return k in CATALOGS.en ? (k as Key) : 'err_generic';
};

/** Called when any request is answered 401: the session is gone, so the saved data must go (set by the component). */
let onSessionLost: (() => void) | null = null;

async function call<T>(csrf: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf': csrf },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401) onSessionLost?.();
  if (!res.ok)
    throw Object.assign(new Error(json?.error?.code ?? 'generic'), {
      api: true,
      status: res.status,
    });
  return json as T;
}

/** Shrinks a phone photo to at most 1280 px on the long side. A convenience only: the server checks and re-encodes. */
async function shrink(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return new Promise((ok, no) =>
    c.toBlob((b) => (b ? ok(b) : no(new Error('image_unreadable'))), 'image/jpeg', 0.85),
  );
}

interface PhotoRead {
  status: 'ok' | 'none' | 'unavailable';
  plateReadId: string;
  candidates: { text: string; confidence: number }[];
}

export function GateApp(props: {
  csrf: string;
  owner: string;
  building: string;
  /** The building's time zone: every time on this screen is shown in it, not in the phone's. */
  timeZone: string;
  name: string;
  gates: Gate[];
  companies: { id: string; name: string }[];
  /** The counter as the server saw it when it made the page, so the first screen is already right. */
  start: { inside: number; bays: number };
  logout: (f: FormData) => Promise<void>;
  /** Demo only: the synthetic photos offered in place of a camera. */
  samples?: { file: string; known: boolean }[];
}) {
  const { csrf, gates, companies, owner } = props;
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
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);
  const acting = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [photoId, setPhotoId] = useState<string | null>(null);
  const [samplesOpen, setSamplesOpen] = useState(false);
  const [req, setReq] = useState<Req | null>(null);
  const [askCompany, setAskCompany] = useState(companies[0]?.id ?? '');
  const [purpose, setPurpose] = useState('');
  const [passCode, setPassCode] = useState('');
  const cache = useRef<Map<string, string> | null>(null);
  const L = (k: Key, v?: Record<string, string | number>) => t(lang, k, v);

  const refreshQueue = useCallback(async () => setQueued((await store.pending()).length), []);

  /** Whether a vehicle is inside once the events still waiting on this phone are counted (known issue 25). */
  async function insideWithQueue(norm: string): Promise<boolean> {
    let now = inside.some((v) => v.plate === norm);
    const waiting = (await store.pending())
      .filter((e) => e.kind === 'event' && e.plate.toUpperCase().replace(/[^A-Z0-9]/g, '') === norm)
      .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
    for (const e of waiting) now = e.direction === 'IN';
    return now;
  }

  /** The server no longer accepts this session: the saved plate list and saved request go now (PRD FR-13). Unsent events stay. */
  const dropSavedData = useCallback(async () => {
    await store.wipeCache();
    cache.current = null;
    localStorage.removeItem('gb-req');
    setInside([]);
    setMsg({ key: 'err_unauthenticated', kind: 'err' });
  }, []);

  useEffect(() => {
    onSessionLost = () => void dropSavedData();
    return () => {
      onSessionLost = null;
    };
  }, [dropSavedData]);

  const refreshInside = useCallback(async () => {
    try {
      const [i, b] = await Promise.all([
        call<{ inside: Inside[] }>(csrf, '/api/gate/inside'),
        call<{ inside: number; totalBays: number }>(csrf, '/api/gate/board'),
      ]);
      setInside(i.inside);
      setCount({ inside: b.inside, bays: b.totalBays });
      setOnline(true);
    } catch (e) {
      // A 401 was already handled in call(); only a real network or server failure means offline.
      if ((e as { status?: number }).status !== 401) setOnline(false);
    }
  }, [csrf]);

  const sync = useCallback(async () => {
    const dropped = await store.dropExpired();
    const r = await store.flush(csrf);
    await refreshQueue();
    if (r.signedOut) {
      // Signed out elsewhere, expired, or the device was revoked. Unsent events stay for the same person's next sign-in.
      await dropSavedData();
      return;
    }
    const lost = dropped + r.rejected.length;
    if (lost > 0) {
      const plates = r.rejected.map((x) => x.plate).join(', ');
      setMsg({ key: 'lostEvents', vars: { n: lost, plates }, kind: 'err' });
    } else if (!r.failed && r.sent > 0) setMsg({ key: 'synced', kind: 'ok' });
    if (r.sent > 0) void refreshInside();
    setOnline(!r.failed);
  }, [csrf, refreshInside, refreshQueue, dropSavedData]);

  // The language and gate remembered on this phone.
  useEffect(() => {
    const l = localStorage.getItem('gb-lang');
    if (isLang(l)) setLang(l);
    const g = localStorage.getItem('gb-gate');
    if (g && gates.some((x) => x.id === g)) setGateId(g);
  }, [gates]);

  // Startup: the service worker, the saved plate list, then the first sync, repeated every minute and on reconnecting.
  useEffect(() => {
    if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js');
    void (async () => {
      await store.claim(owner);
      cache.current = await store.loadCache();
      await refreshQueue();
      await refreshInside();
      try {
        const c = await call<{ plates: { plate: string; company: string }[] }>(
          csrf,
          '/api/gate/cache',
        );
        await store.saveCache(c.plates);
        cache.current = new Map(c.plates.map((p) => [p.plate, p.company]));
      } catch {
        /* keep the older saved list */
      }
      await sync();
    })();
    const iv = setInterval(() => void sync(), LAST_SYNC_MS);
    const up = () => void sync();
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      clearInterval(iv);
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, [csrf, owner, refreshInside, refreshQueue, sync]);

  // An open request survives a reload of the page (known issue 31): it is kept on this phone until it is answered
  // or the guard signs out, and the poll below then fetches its real state. A saved one the server no longer knows
  // is dropped.
  const [reqLoaded, setReqLoaded] = useState(false);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('gb-req') ?? 'null') as Req | null;
      if (saved && typeof saved.id === 'string' && OPEN.includes(saved.status))
        void call<{ status: Req['status'] }>(csrf, `/api/requests/${saved.id}`)
          .then((r) => {
            // Answered while the page was away: the next check of that plate finds the answer by itself, so the
            // card is not brought back next to a fresh result.
            if (OPEN.includes(r.status)) setReq({ ...saved, status: r.status });
            else localStorage.removeItem('gb-req');
          })
          .catch((err) => {
            // The server says it does not know the request: forget it. No network: keep it on screen as saved.
            if ((err as { api?: boolean }).api) localStorage.removeItem('gb-req');
            else setReq(saved);
          });
    } catch {
      localStorage.removeItem('gb-req');
    }
    setReqLoaded(true);
  }, [csrf]);
  useEffect(() => {
    if (!reqLoaded) return;
    if (req && OPEN.includes(req.status)) localStorage.setItem('gb-req', JSON.stringify(req));
    else localStorage.removeItem('gb-req');
  }, [req, reqLoaded]);

  // While a request is open, ask the server for its state every two seconds (FR-17).
  const reqId = req && OPEN.includes(req.status) ? req.id : null;
  useEffect(() => {
    if (!reqId) return;
    const iv = setInterval(() => {
      call<{ status: Req['status'] }>(csrf, `/api/requests/${reqId}`)
        .then((r) =>
          setReq((cur) => (cur && cur.id === reqId ? { ...cur, status: r.status } : cur)),
        )
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(iv);
  }, [reqId, csrf]);

  useEffect(() => {
    document.documentElement.lang = lang;
    localStorage.setItem('gb-lang', lang);
  }, [lang]);

  async function check(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    setShown(null);
    const p = plate.trim();
    if (!p) return setMsg({ key: 'err_plate_empty', kind: 'err' });
    setBusy(true);
    try {
      const look = await call<Lookup>(csrf, '/api/gate/lookup', {
        plate: p,
        gateId,
        ...(photoId ? { plateReadId: photoId } : {}),
      });
      setShown({ look, offline: false });
      setOnline(true);
    } catch (err) {
      if ((err as { api?: boolean }).api)
        setMsg({ key: errKey((err as Error).message), kind: 'err' });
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
    }
  }

  /** A photo of the plate. The reader only suggests: the text lands in the plate box and the guard presses Check. */
  async function readPhoto(file: File | undefined, raw = false) {
    if (!file) return;
    setMsg(null);
    setShown(null);
    setBusy(true);
    try {
      let body: Blob;
      try {
        body = raw ? file : await shrink(file);
      } catch {
        throw new Error('image_unreadable');
      }
      const res = await fetch('/api/plates/read', {
        method: 'POST',
        headers: { 'content-type': 'image/jpeg', 'x-csrf': csrf },
        body,
      }).catch(() => {
        throw Object.assign(new Error('network'), { api: true });
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 401) onSessionLost?.();
      if (!res.ok) throw Object.assign(new Error(json?.error?.code ?? 'generic'), { api: true });
      const r = json as PhotoRead;
      const top = r.candidates[0];
      setPhotoId(r.status === 'ok' ? r.plateReadId : null);
      if (r.status === 'ok' && top) {
        setPlate(top.text);
        setMsg({
          key: 'photoRead',
          vars: { pct: String(Math.round(top.confidence * 100)) },
          kind: 'ok',
        });
      } else setMsg({ key: r.status === 'none' ? 'photoNone' : 'photoDown', kind: 'ok' });
    } catch (err) {
      const code = (err as Error).message;
      setMsg({ key: errKey(code), kind: 'err' });
    } finally {
      if (fileInput.current) fileInput.current.value = '';
      setBusy(false);
    }
  }

  /** Records an entry, exit or turn-away. Without a network the event waits on the phone under the same id. */
  async function act(
    kind: 'IN' | 'OUT' | 'AWAY',
    plateText: string,
    extra: { requestId?: string; passId?: string } = {},
  ) {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setMsg(null);
    const id = crypto.randomUUID();
    const at = new Date().toISOString();
    const base = { clientEventId: id, gateId, plate: plateText, occurredAt: at };
    try {
      if (!navigator.onLine) throw new TypeError('offline');
      if (kind === 'AWAY') await call(csrf, '/api/gate/refusals', base);
      else {
        const r = await call<{ status: string; flagged: boolean }>(csrf, '/api/gate/events', {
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
          acting.current = false;
          setBusy(false);
          return;
        }
      }
      setMsg({
        key: kind === 'IN' ? 'recordedIn' : kind === 'OUT' ? 'recordedOut' : 'recordedAway',
        kind: 'ok',
      });
      setOnline(true);
      void refreshInside();
    } catch (err) {
      if ((err as { api?: boolean }).api) {
        setMsg({ key: errKey((err as Error).message), kind: 'err' });
        acting.current = false;
        setBusy(false);
        return;
      }
      // A second tap on the same direction would queue a duplicate that the server records as a sync issue.
      const norm = plateText.toUpperCase().replace(/[^A-Z0-9]/g, '');
      // Only a true duplicate is skipped: the newest event already waiting on this phone for the plate goes the same way.
      // The cached inside list is never used to drop an event, because it can be out of date.
      const newest = (await store.pending())
        .filter(
          (e) => e.kind === 'event' && e.plate.toUpperCase().replace(/[^A-Z0-9]/g, '') === norm,
        )
        .sort((x, y) => y.occurredAt.localeCompare(x.occurredAt))[0];
      const already = kind !== 'AWAY' && newest?.direction === kind;
      if (!already)
        await store.enqueue({
          ...base,
          ...extra,
          direction: kind === 'OUT' ? 'OUT' : 'IN',
          kind: kind === 'AWAY' ? 'refusal' : 'event',
        });
      await refreshQueue();
      setOnline(false);
      setMsg({ key: 'offlineSaved', kind: 'ok' });
    }
    setShown(null);
    // Only the request this action belongs to is finished; another plate's open request stays on screen.
    setReq((cur) => (cur && extra.requestId === cur.id ? null : cur));
    setPlate('');
    acting.current = false;
    setBusy(false);
  }

  /** Asks the visited company. From here the guard waits for the answer, which arrives by polling. */
  async function askCompanyNow(look: Lookup) {
    if (!askCompany) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await call<{ id: string }>(csrf, '/api/requests', {
        plate: look.plate,
        companyId: askCompany,
        purpose,
      });
      setReq({
        id: r.id,
        plate: look.plate,
        company: companies.find((c) => c.id === askCompany)?.name ?? '',
        status: 'PENDING',
      });
      setShown(null);
      setPurpose('');
    } catch (err) {
      setMsg({ key: errKey((err as Error).message), kind: 'err' });
    }
    setBusy(false);
  }

  async function cancelRequest() {
    if (!req) return;
    setBusy(true);
    try {
      const r = await call<{ cancelled: boolean }>(csrf, `/api/requests/${req.id}/cancel`, {});
      if (r.cancelled) setReq({ ...req, status: 'CANCELLED' });
      else {
        // Someone answered a moment earlier: show what really happened.
        const cur = await call<{ status: Req['status'] }>(csrf, `/api/requests/${req.id}`);
        setReq({ ...req, status: cur.status });
      }
    } catch (err) {
      setMsg({ key: errKey((err as Error).message), kind: 'err' });
    }
    setBusy(false);
  }

  /** A visitor pass: the six-digit code and the confirmed plate. */
  async function checkPass() {
    setMsg(null);
    setShown(null);
    const p = plate.trim();
    if (!p) return setMsg({ key: 'err_plate_empty', kind: 'err' });
    setBusy(true);
    try {
      const r = await call<{ passId: string; look: Lookup }>(csrf, '/api/gate/pass-check', {
        code: passCode,
        plate: p,
        gateId,
      });
      setShown({ look: r.look, offline: false, passId: r.passId });
      setPassCode('');
    } catch (err) {
      const c = (err as Error).message;
      if (!(err as { api?: boolean }).api) {
        setOnline(false);
        setMsg({ key: 'offlinePass', kind: 'err' });
      } else setMsg({ key: c === 'pass_not_found' ? 'passNotFound' : errKey(c), kind: 'err' });
    }
    setBusy(false);
  }

  const logoutForm = useRef<HTMLFormElement>(null);
  const wiped = useRef(false);

  async function leave() {
    // Nothing readable stays on the phone after sign-out.
    await store.wipeCache();
    localStorage.removeItem('gb-req');
    if ('caches' in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  }

  const v = shown?.look;
  const offline = shown?.offline === true;
  const tone = v ? resultTone(v, offline) : '';
  const headline = v ? L(resultHeadline(v, offline)) : '';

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
          <form
            ref={logoutForm}
            action={props.logout}
            onSubmit={(e) => {
              if (wiped.current) return;
              // Clear the phone first, then send the form, so the redirect cannot cut the wipe short.
              e.preventDefault();
              void leave().then(() => {
                wiped.current = true;
                logoutForm.current?.requestSubmit();
              });
            }}
          >
            <input type="hidden" name="csrf" value={csrf} />
            <button type="submit" className="btn quiet">
              {L('signOut')}
            </button>
          </form>
        </div>
      </header>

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

      <section className="gcount" aria-live="polite">
        <span className="gv">{count.inside}</span>
        <span className="gc">
          {L('inside')}
          {count.bays > 0 ? ` · ${L('ofBays', { n: count.bays })}` : ''}
        </span>
      </section>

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
        <p id="gate-plate-hint" className={plateOdd ? 'ghint' : 'ghint empty'} role="status">
          {plateOdd ? L('plateOdd') : ''}
        </p>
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
          className="btn big"
          style={{ width: '100%' }}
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
              Demo: choose one of 12 sample photos (a camera is not used in the demo)
            </summary>
            <div className="thumbs">
              {props.samples.map((x, i) => (
                <button
                  key={x.file}
                  type="button"
                  disabled={busy || !online}
                  aria-label={`Sample photo ${i + 1}`}
                  onClick={async () => {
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

      {msg ? (
        <p className={`gmsg ${msg.kind}`} role={msg.kind === 'err' ? 'alert' : 'status'}>
          {L(msg.key, msg.vars)}
        </p>
      ) : null}

      {v ? (
        <section className={`gresult ${tone}`} aria-live="assertive">
          <div className="gh">{headline}</div>
          <div className="gp mono">{v.plate}</div>
          {offline ? (
            <>
              {v.company ? <p className="gwhy">{v.company.name}</p> : null}
              {offlineNotes(v).map((k) => (
                <p key={k} className="gwhy">
                  {L(k)}
                </p>
              ))}
            </>
          ) : (
            <>
              <p className="gwhy">
                {t(lang, `reason_${v.reason}` as Key)}
                {v.company ? ` · ${v.company.name}` : ''}
              </p>
              {v.outcome === 'ASK' ? <p className="gwhy">{L('askNote')}</p> : null}
            </>
          )}
          <div className="grow">
            {v.alreadyInside ? (
              <button
                className="btn primary big"
                disabled={busy}
                onClick={() => void act('OUT', v.plate)}
              >
                {L('checkOut')}
              </button>
            ) : offline || v.outcome === 'ALLOW' ? (
              <>
                <button
                  className="btn primary big"
                  disabled={busy}
                  onClick={() =>
                    void act('IN', v.plate, shown?.passId ? { passId: shown.passId } : {})
                  }
                >
                  {L('letIn')}
                </button>
                <button
                  className="btn big"
                  disabled={busy}
                  onClick={() => void act('AWAY', v.plate)}
                >
                  {L('turnAway')}
                </button>
              </>
            ) : v.outcome === 'ASK' && companies.length > 0 ? (
              <div className="gask">
                <label className="glabel" htmlFor="ask-company">
                  {L('company')}
                </label>
                <select
                  id="ask-company"
                  value={askCompany}
                  onChange={(e) => setAskCompany(e.target.value)}
                >
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <label className="glabel" htmlFor="ask-purpose">
                  {L('purpose')}
                </label>
                {props.samples && props.samples.length > 0 ? (
                  <select
                    id="ask-purpose"
                    value={purpose}
                    onChange={(e) => setPurpose(e.target.value)}
                  >
                    <option value="">-</option>
                    {['Meeting', 'Delivery', 'Interview', 'Maintenance visit', 'Client visit'].map(
                      (x) => (
                        <option key={x} value={x}>
                          {x}
                        </option>
                      ),
                    )}
                  </select>
                ) : (
                  <input
                    id="ask-purpose"
                    maxLength={80}
                    value={purpose}
                    onChange={(e) => setPurpose(e.target.value)}
                  />
                )}
                <div className="grow">
                  <button
                    className="btn primary big"
                    disabled={busy || !askCompany}
                    onClick={() => void askCompanyNow(v)}
                  >
                    {L('askCompany')}
                  </button>
                  <button
                    className="btn big"
                    disabled={busy}
                    onClick={() => void act('AWAY', v.plate)}
                  >
                    {L('turnAway')}
                  </button>
                </div>
              </div>
            ) : v.outcome === 'ASK' ? (
              <button
                className="btn primary big"
                disabled={busy}
                onClick={() => void act('AWAY', v.plate)}
              >
                {L('turnAway')}
              </button>
            ) : (
              <button
                className="btn primary big"
                onClick={() => {
                  setShown(null);
                  setPlate('');
                }}
              >
                {L('done')}
              </button>
            )}
          </div>
        </section>
      ) : null}

      {req ? (
        <section
          className={`gresult ${req.status === 'APPROVED' ? 'ok' : OPEN.includes(req.status) ? 'ask' : 'deny'}`}
          aria-live="assertive"
        >
          <div className="gh">
            {OPEN.includes(req.status)
              ? L(req.status === 'PENDING' ? 'reqWaiting' : 'reqEscalated', {
                  company: req.company,
                })
              : L(`req_${req.status}` as Key)}
          </div>
          <div className="gp mono">{req.plate}</div>
          <div className="grow">
            {req.status === 'APPROVED' ? (
              <button
                className="btn primary big"
                disabled={busy}
                onClick={() => void act('IN', req.plate, { requestId: req.id })}
              >
                {L('letIn')}
              </button>
            ) : OPEN.includes(req.status) ? (
              <button className="btn big" disabled={busy} onClick={() => void cancelRequest()}>
                {L('cancelRequest')}
              </button>
            ) : (
              <button
                className="btn primary big"
                disabled={busy}
                onClick={() => void act('AWAY', req.plate)}
              >
                {L('turnAway')}
              </button>
            )}
          </div>
        </section>
      ) : null}

      <section className="gpass">
        <h2>{L('passSection')}</h2>
        <label className="glabel" htmlFor="pass-code">
          {L('passCode')}
        </label>
        <div className="grow">
          <input
            id="pass-code"
            className="mono"
            inputMode="numeric"
            autoComplete="off"
            maxLength={7}
            placeholder="000000"
            value={passCode}
            onChange={(e) => setPassCode(e.target.value.replace(/[^0-9 ]/g, ''))}
          />
          <button
            className="btn big"
            disabled={busy || passCode.replace(/\s/g, '').length !== 6}
            onClick={() => void checkPass()}
          >
            {L('passCheck')}
          </button>
        </div>
      </section>

      <section className="glist">
        <div className="gl-h">
          <h2>{L('insideList')}</h2>
          <button className="btn quiet" onClick={() => void refreshInside()}>
            {L('refresh')}
          </button>
        </div>
        {inside.length === 0 ? (
          // Cars are inside but the list is still on its way: do not say that there are none.
          <p className="mut">{count.inside === 0 ? L('insideEmpty') : ''}</p>
        ) : (
          <ul>
            {inside.map((i) => (
              <li key={i.plate}>
                <div>
                  <span className="mono">{i.plate}</span>
                  <span className="mut">
                    {' '}
                    {i.company ?? L('visitor')} ·{' '}
                    {L('since', { t: clock(i.since, lang, props.timeZone) })}
                  </span>
                </div>
                <button className="btn" disabled={busy} onClick={() => void act('OUT', i.plate)}>
                  {L('checkOut')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
