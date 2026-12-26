import Link from 'next/link';
import { services } from '../../../server/container';
import { readNotice } from '../../../server/flash';
import { recordedAnswer } from '../../../server/messages';
import { clientIp } from '../../../server/session';
import { answerLinkAction } from '../../actions';
import { Gate } from '../../_ui/Gate';
import { PUB_LANGS, PUB_LANG_NAME, pickLang, pt, type PubKey } from '../../_ui/pubtext';
import { q1, showPlate } from '../../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Approve a visitor' };

const STATUS: Record<string, PubKey> = {
  APPROVED: 'alreadyApproved',
  DECLINED: 'alreadyDeclined',
  EXPIRED: 'alreadyExpired',
  CANCELLED: 'alreadyCancelled',
  REVOKED: 'alreadyRevoked',
};

/**
 * The page behind an approval link. Opening it only reads (a link scanner can open it safely); the answer is a
 * separate form post with a confirm step, and that post uses the token up.
 */
export default async function ApprovalLink({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await params;
  const q = await searchParams;
  const lang = pickLang(q1(q.lang));
  const done = q1(q.done);
  const m = q1(q.m);
  const notice = await readNotice(m);
  const page = await services().requests.linkPage(token, await clientIp());

  // Success comes from the request itself, never from the address alone (AC-LINK-4).
  const answered = recordedAnswer(page, done);
  const refused = page !== null && notice?.e === 'forbidden';
  const keep = answered ? `&done=${answered}` : refused ? `&m=${encodeURIComponent(m!)}` : '';

  const langs = (
    <p className="links" role="group" aria-label={pt(lang, 'language')}>
      {PUB_LANGS.map((l) => (
        <Link key={l} href={`/r/${encodeURIComponent(token)}?lang=${l}${keep}`} lang={l}>
          {PUB_LANG_NAME[l]}
        </Link>
      ))}
    </p>
  );

  if (page && (answered || refused))
    return (
      <Gate title={pt(lang, 'linkTitle')} lang={lang}>
        <p className="mono big plate">{showPlate(page.plate)}</p>
        <p className={`msg ${answered ? 'ok' : 'err'}`} role="status">
          {pt(lang, answered ? `${answered}Done` : 'forbidden')}
        </p>
        {langs}
      </Gate>
    );
  if (!page)
    return (
      <Gate title={pt(lang, 'linkTitle')} lang={lang}>
        <p className="msg err">{pt(lang, 'notFound')}</p>
        {langs}
      </Gate>
    );

  const closed = STATUS[page.status];
  // What happened to the request says more than what happened to the link.
  const note = closed ?? (page.tokenUsed ? 'linkUsed' : page.tokenExpired ? 'linkExpired' : null);
  return (
    <Gate
      lang={lang}
      title={pt(lang, note ? 'linkTitle' : 'approveTitle')}
      lead={pt(lang, note ? 'passAt' : 'approveLead', {
        company: page.companyName,
        building: page.buildingName,
      })}
    >
      <dl className="facts">
        <dt>{pt(lang, 'plate')}</dt>
        <dd className="mono big">{showPlate(page.plate)}</dd>
        <dt>{pt(lang, 'purpose')}</dt>
        <dd>{page.purpose ?? pt(lang, 'noPurpose')}</dd>
      </dl>
      {note ? (
        <p className="msg" role="status">
          {pt(lang, note)}
        </p>
      ) : (
        <form action={answerLinkAction}>
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="lang" value={lang} />
          <p className="hint">{pt(lang, 'confirmHint')}</p>
          <div className="actions">
            <button className="btn primary big" name="decision" value="approve">
              {pt(lang, 'approve')}
            </button>
            <button className="btn big" name="decision" value="decline">
              {pt(lang, 'decline')}
            </button>
          </div>
        </form>
      )}
      {langs}
    </Gate>
  );
}
