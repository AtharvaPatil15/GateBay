import { redirect } from 'next/navigation';
import { services } from '../server/container';
import { currentAuth } from '../server/session';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const auth = await currentAuth();
  // A visitor to a public demo has no account, so the sign-in form would be a dead end.
  if (!auth) redirect(services().demo.enabled ? '/demo' : '/login');
  redirect(
    auth.role === 'building_manager'
      ? '/overview'
      : auth.role === 'company_admin'
        ? '/requests'
        : auth.role === 'guard'
          ? '/gate'
          : '/platform',
  );
}
