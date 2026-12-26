import type { Key, Lang } from './i18n';
import { OPEN, say, type Act, type Req } from './types';

/** A request the guard sent to a company, until it is answered and acted on. */
export function RequestCard(props: {
  req: Req;
  lang: Lang;
  busy: boolean;
  act: Act;
  cancel: () => void;
}) {
  const { req, busy, act, cancel } = props;
  const L = say(props.lang);
  return (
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
          <button className="btn big" disabled={busy} onClick={() => cancel()}>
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
  );
}
