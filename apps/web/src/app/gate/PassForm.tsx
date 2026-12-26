import type { Lang } from './i18n';
import { say } from './types';

/** A visitor pass is checked by its six-digit code, together with the plate typed above. */
export function PassForm(props: {
  lang: Lang;
  busy: boolean;
  code: string;
  setCode: (code: string) => void;
  check: () => void;
}) {
  const { busy, code, setCode, check } = props;
  const L = say(props.lang);
  return (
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
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/[^0-9 ]/g, ''))}
        />
        <button
          className="btn big"
          disabled={busy || code.replace(/\s/g, '').length !== 6}
          onClick={() => check()}
        >
          {L('passCheck')}
        </button>
      </div>
    </section>
  );
}
