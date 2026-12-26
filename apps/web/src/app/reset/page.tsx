import { resetAction } from '../actions';
import { readNotice } from '../../server/flash';
import { Flash } from '../_ui/Flash';
import { Gate } from '../_ui/Gate';

export const metadata = { title: 'Choose a new password' };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; m?: string }>;
}) {
  const q = await searchParams;
  const notice = await readNotice(q.m);
  return (
    <Gate title="Choose a new password" lead="Use 12 to 128 characters. A long phrase works well.">
      <Flash notice={notice} />
      <form action={resetAction}>
        <input type="hidden" name="token" value={q.token ?? ''} />
        <div className="field">
          <label htmlFor="password">New password</label>
          <input
            className="in"
            id="password"
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={128}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="again">Type it again</label>
          <input
            className="in"
            id="again"
            name="again"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={128}
            required
          />
        </div>
        <button className="btn primary wide" type="submit">
          Save password
        </button>
      </form>
    </Gate>
  );
}
