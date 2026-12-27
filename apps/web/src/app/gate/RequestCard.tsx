import { showPlate } from '../_ui/format';
import type { Key, Lang } from './i18n';
import { OPEN, say, type Act, type Req } from './types';

const tone = (status: Req['status']) => {
  if (OPEN.includes(status)) return 'ask';
  if (status === 'APPROVED') return 'ok';
  return status === 'CANCELLED' ? 'flag' : 'deny';
};

/** A request the guard sent to a company, until the car is dealt with or the card is closed. */
export function RequestCard(props: {
  req: Req;
  lang: Lang;
  busy: boolean;
  act: Act;
  cancel: () => void;
  close: () => void;
}) {
  const { req, busy, act, cancel, close } = props;
  const L = say(props.lang);
  const open = OPEN.includes(req.status);
  const over = !open && req.status !== 'APPROVED';
  return (
    <section className={`gresult ${tone(req.status)}`} aria-live="assertive">
      <div className="gh">
        {open
          ? L(req.status === 'PENDING' ? 'reqWaiting' : 'reqEscalated', { company: req.company })
          : L(`req_${req.status}` as Key)}
      </div>
      <div className="gp mono">{showPlate(req.plate)}</div>
      {/* With several cards open, the guard has to know which company each one is about. */}
      {!open && req.company ? <p className="gwhy">{req.company}</p> : null}
      <div className="grow">
        {req.status === 'APPROVED' ? (
          <button
            className="btn primary big"
            disabled={busy}
            onClick={() => void act('IN', req.plate, { requestId: req.id })}
          >
            {L('letIn')}
          </button>
        ) : open ? (
          <button className="btn big" disabled={busy} onClick={cancel}>
            {L('cancelRequest')}
          </button>
        ) : null}
        {/* A request the guard cancelled says nothing about the car: nothing to record. */}
        {over && req.status !== 'CANCELLED' ? (
          <button
            className="btn primary big"
            disabled={busy}
            onClick={() => void act('AWAY', req.plate)}
          >
            {L('turnAway')}
          </button>
        ) : null}
        {over ? (
          <button className="btn big" onClick={close}>
            {L('close')}
          </button>
        ) : null}
      </div>
    </section>
  );
}
