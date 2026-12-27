import { showPlate } from '../_ui/format';
import { Headline } from './Headline';
import { t, type Key, type Lang } from './i18n';
import { say, type Act, type Shown } from './types';
import { dayClock, offlineNotes, passNote, resultHeadline, resultTone, type Lookup } from './view';

/** What the check found, and what the guard can do about it. */
export function ResultCard(props: {
  shown: Shown;
  lang: Lang;
  timeZone: string;
  busy: boolean;
  companies: { id: string; name: string }[];
  /** In the demo the purpose is picked from a list, so no visitor types personal data. */
  demo: boolean;
  askCompany: string;
  setAskCompany: (id: string) => void;
  purpose: string;
  setPurpose: (text: string) => void;
  act: Act;
  ask: (look: Lookup) => void;
  done: () => void;
}) {
  const { shown, lang, busy, companies, demo, askCompany, setAskCompany } = props;
  const { purpose, setPurpose, act, ask, done } = props;
  const L = say(lang);
  const v = shown.look;
  const offline = shown.offline;
  const tone = resultTone(v, offline);
  const note = passNote(v);
  const headline = L(resultHeadline(v, offline));
  return (
    <section className={`gresult ${tone}`} aria-live="assertive">
      <Headline tone={tone}>{headline}</Headline>
      <div className="gp mono">{showPlate(v.plate)}</div>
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
          {note && v.pass ? (
            <p className="gwhy">
              {L(note, {
                from: dayClock(v.pass.validFrom, lang, props.timeZone),
                to: dayClock(v.pass.validTo, lang, props.timeZone),
              })}
            </p>
          ) : null}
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
              onClick={() => void act('IN', v.plate, shown.passId ? { passId: shown.passId } : {})}
            >
              {L('letIn')}
            </button>
            <button className="btn big" disabled={busy} onClick={() => void act('AWAY', v.plate)}>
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
              <option value="">{L('chooseCompany')}</option>
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <label className="glabel" htmlFor="ask-purpose">
              {L('purpose')}
            </label>
            {demo ? (
              <select id="ask-purpose" value={purpose} onChange={(e) => setPurpose(e.target.value)}>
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
                onClick={() => ask(v)}
              >
                {L('askCompany')}
              </button>
              <button className="btn big" disabled={busy} onClick={() => void act('AWAY', v.plate)}>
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
          <button className="btn primary big" onClick={done}>
            {L('done')}
          </button>
        )}
      </div>
    </section>
  );
}
