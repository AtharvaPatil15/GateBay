import { showPlate } from '../_ui/format';
import { Headline } from './Headline';
import type { Key, Lang } from './i18n';
import { OPEN, say, type Act, type Req } from './types';
import type { Tone } from './view';

const toneOf = (status: Req['status']): Tone => {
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
  const tone = toneOf(req.status);
  return (
    <section className={`gresult ${tone}${open ? ' waiting' : ''}`} aria-live="assertive">
      <Headline tone={tone}>
        {open
          ? L(req.status === 'PENDING' ? 'reqWaiting' : 'reqEscalated', { company: req.company })
          : L(`req_${req.status}` as Key)}
      </Headline>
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
