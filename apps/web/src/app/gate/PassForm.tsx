import type { Key, Lang } from './i18n';
import { PassScanner } from './PassScanner';
import type { PassEntry } from './qr';
import { say } from './types';

/** A visitor pass is checked by its QR code or its six-digit code, together with the plate typed above. */
export function PassForm(props: {
  lang: Lang;
  busy: boolean;
  online: boolean;
  code: string;
  setCode: (code: string) => void;
  /** A pass was scanned and waits for the plate. */
  scanned: boolean;
  check: () => void;
  scanning: boolean;
  scan: () => void;
  found: (pass: PassEntry) => void;
  closeScan: (why?: Key) => void;
}) {
  const { busy, code, setCode, scanned, check } = props;
  const L = say(props.lang);
  return (
    <section className="gpass">
      <h2>{L('passSection')}</h2>
      {props.scanning ? (
        <PassScanner lang={props.lang} found={props.found} close={props.closeScan} />
      ) : (
        <button
          type="button"
          className="btn big wide"
          disabled={busy || !props.online}
          onClick={() => props.scan()}
        >
          {L('scanPass')}
        </button>
      )}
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
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/[^0-9 ]/g, ''))}
        />
        <button
          className="btn big"
          disabled={busy || (!scanned && code.replace(/\s/g, '').length !== 6)}
          onClick={() => check()}
        >
          {L('passCheck')}
        </button>
      </div>
    </section>
  );
}
