import Link from 'next/link';
import QRCode from 'qrcode';
import { services } from '../../../server/container';
import { Gate } from '../../_ui/Gate';
import { PUB_LANGS, PUB_LANG_NAME, pickLang, pt, type PubKey } from '../../_ui/pubtext';
import { q1, showPlate } from '../../_ui/format';
import { dayClock } from '../../gate/view';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Visitor pass' };

/** The visitor's pass: a QR of the token, the six-digit code, and the window. Nothing about anyone else. */
export default async function PassLink({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await params;
  const lang = pickLang(q1((await searchParams).lang));
  const pass = await services().passes.page(token);
  const langs = (
    <p className="links" role="group" aria-label={pt(lang, 'language')}>
      {PUB_LANGS.map((l) => (
        <Link key={l} href={`/p/${encodeURIComponent(token)}?lang=${l}`} lang={l}>
          {PUB_LANG_NAME[l]}
        </Link>
      ))}
    </p>
  );
  if (!pass)
    return (
      <Gate title={pt(lang, 'passTitle')} lang={lang}>
        <p className="msg err">{pt(lang, 'notFound')}</p>
        {langs}
      </Gate>
    );
  const now = new Date();
  const status: PubKey =
    pass.status === 'ACTIVE' && pass.validTo <= now
      ? 'statusEXPIRED'
      : (`status${pass.status}` as PubKey);
  const usable = status === 'statusACTIVE' && pass.validFrom <= now;
  const svg = usable ? await QRCode.toString(token, { type: 'svg', margin: 1, width: 220 }) : null;
  return (
    <Gate
      lang={lang}
      title={pt(lang, 'passTitle')}
      lead={`${pt(lang, 'passFor', { name: pass.visitorName })} · ${pt(lang, 'passAt', { company: pass.companyName, building: pass.buildingName })}`}
    >
      <p className={`msg ${usable ? 'ok' : 'err'}`} role="status">
        {usable
          ? pt(lang, 'statusACTIVE')
          : status === 'statusACTIVE'
            ? pt(lang, 'passNotYet', { from: dayClock(pass.validFrom, lang, pass.timeZone) })
            : pt(lang, status)}
      </p>
      {usable ? (
        <>
          <p className="hint">{pt(lang, 'passCode')}</p>
          <div
            role="img"
            aria-label="QR"
            style={{ width: 220, margin: '0 auto' }}
            dangerouslySetInnerHTML={{ __html: svg! }}
          />
          <p className="mono big c" style={{ letterSpacing: '0.2em' }}>
            {pass.code}
          </p>
        </>
      ) : null}
      <dl className="facts">
        <dt>{pt(lang, 'passPlate')}</dt>
        <dd className="mono">{pass.plate ? showPlate(pass.plate) : pt(lang, 'passAnyPlate')}</dd>
        <dt>{pt(lang, 'passValid')}</dt>
        <dd>
          {dayClock(pass.validFrom, lang, pass.timeZone)} –{' '}
          {dayClock(pass.validTo, lang, pass.timeZone)}
          <br />
          <span className="mut">{pass.timeZone}</span>
        </dd>
        <dt>{pt(lang, 'passEntries')}</dt>
        <dd className="mono">
          {pass.entriesUsed} / {pass.maxEntries}
        </dd>
      </dl>
      {langs}
    </Gate>
  );
}
