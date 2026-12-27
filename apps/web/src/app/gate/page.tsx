import { redirect } from 'next/navigation';
import { services } from '../../server/container';
import { currentAuth, requireAuth, revokedPhone } from '../../server/session';
import { logoutAction } from '../actions';
import { DemoBar } from '../demo/DemoBar';
import { GateApp } from './GateApp';
import { RevokedPhone } from './RevokedPhone';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Gate' };

export default async function GatePage() {
  // Opened after the device was revoked: not the sign-in page yet, because this phone may still hold entries.
  const revoked = (await currentAuth()) ? null : await revokedPhone();
  if (revoked)
    return <RevokedPhone csrf={revoked.csrf} owner={`${revoked.userId}:${revoked.buildingId}`} />;
  const auth = await requireAuth(['guard', 'building_manager']);
  if (!auth.buildingId) redirect('/account');
  const [board, me] = await Promise.all([
    services().gate.board(auth),
    services().directory.me(auth),
  ]);
  return (
    <>
      <DemoBar auth={auth} flat />
      <GateApp
        timeZone={board.timeZone}
        csrf={auth.csrf}
        signed={auth.deviceId !== null}
        owner={`${auth.userId}:${auth.buildingId}`}
        building={me.building}
        name={me.name}
        gates={board.gates}
        start={{ inside: board.inside, bays: board.totalBays }}
        companies={board.companies}
        logout={logoutAction}
        samples={auth.sandbox ? services().demo.samplePhotos() : []}
      />
    </>
  );
}
